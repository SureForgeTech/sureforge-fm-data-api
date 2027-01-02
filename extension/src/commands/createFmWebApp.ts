import { randomUUID } from 'crypto';
import { dropLostReferences, fieldsForSavedForm } from '../services/sourceChange';
import {
  prepareStarterSwitch,
  suggestStarterPairs,
  targetFits,
  type StarterPair
} from '../services/starterSwitch';
import * as vscode from 'vscode';
import {
  eventRegistrationExample,
  intakeStarters,
  isCatalogueIntakeLayout,
  starterById,
  type IntakeDefinition,
  type IntakeStarter,
  type LayoutDefinition
} from '@fmweb/shared';
import { designerLayoutMetadata, designerPortalMetadata } from '../fmweb/fieldMetadata';
import { FmWebAppPanel } from '../webviews/fmWebApp';
import { FmWebIntakeService, type SavedIntake } from '../services/fmWebIntakeService';
import {
  containerAppFields,
  RECEIVED_MESSAGE,
  registrationAppFromFields,
  writableAppFields
} from '../services/fmWebAppModel';
import { templateApp } from '../services/fmWebTemplateMatch';
import { MAX_FORM_PROMPT_LENGTH, suggestPromptFields } from '../services/fmWebPromptDraft';
import { checkPortalAgainstSchema } from '../services/fmWebSchemaCheck';
import type { FMClient } from '../services/fmClient';
import type { FmWebProjectService } from '../services/fmWebProjectService';
import type { FmWebRuntimeGenerator } from '../services/fmWebRuntimeGenerator';
import type { Logger } from '../services/logger';
import type { ProfileStore } from '../services/profileStore';
import type { SchemaSnapshotStore } from '../services/schemaSnapshotStore';
import type { ConnectionProfile } from '../types/fm';

/** The key the pending first-run wizard is stored under while a folder is opened. */
export const PENDING_FIRST_RUN_KEY = 'filemaker.pendingFirstRunWizard';

interface CreateAppDependencies {
  context: vscode.ExtensionContext;
  project: FmWebProjectService;
  generator: FmWebRuntimeGenerator;
  profileStore: ProfileStore;
  fmClient: FMClient;
  snapshotStore: SchemaSnapshotStore;
  logger: Pick<Logger, 'warn'>;
}

export interface CreateAppOptions {
  source?: 'filemaker' | 'draft' | 'sample';
  changeSource?: boolean;
  /** The starter the user picked. The wizard asks for one when this is absent. */
  starter?: string;
  /** A saved connection used with layoutName to build the form directly from one layout. */
  profileId?: string;
  /** The exact FileMaker layout used with profileId to build the form directly. */
  layoutName?: string;
  /** The field confirmed for each question of the starter, on profileId and layoutName. */
  matches?: Record<string, string>;
  /** Whether visitors may read the records on the layout. Staff only unless chosen. */
  publicRecords?: boolean;
  /** The saved app identity when changing the field source of a layout-derived form. */
  appId?: string;
  /** The form title to keep when changing the field source of a layout-derived form. */
  title?: string;
}

/** The starter the wizard offers, or the one it was given. */
function pickStarter(chosen?: string): IntakeStarter | undefined {
  if (chosen) return starterById(chosen);
  return undefined;
}

function layoutFormCopy(title: string) {
  return {
    title,
    description: `Fill in the fields for ${title}.`,
    submitLabel: 'Submit',
    successMessage: RECEIVED_MESSAGE
  };
}

/** A valid saved-app id derived from the layout name, kept clear of the starter ids. */
function layoutAppIdBase(layoutName: string): string {
  const slug = layoutName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  let base = slug || 'layout-form';
  if (!/^[a-z]/.test(base)) base = `layout-${base}`;
  base = base.slice(0, 55).replace(/-+$/g, '') || 'layout-form';
  if (starterById(base)) base = `${base.slice(0, 48).replace(/-+$/g, '')}-layout`;
  return base;
}

function suffixedAppId(base: string, index: number): string {
  if (index === 1) return base;
  const suffix = `-${index}`;
  return `${base.slice(0, Math.max(1, 64 - suffix.length)).replace(/-+$/g, '')}${suffix}`;
}

/** Writable and stored nonglobal container fields in exact layout order, up to the 100-field limit. */
function layoutAppFields(all: ReturnType<typeof designerLayoutMetadata>['fields']) {
  const usable = new Set([
    ...writableAppFields(all).map((field) => field.name),
    ...containerAppFields(all).map((field) => field.name)
  ]);
  const seen = new Set<string>();
  return all
    .filter((field) => {
      if (!usable.has(field.name) || seen.has(field.name)) return false;
      seen.add(field.name);
      return true;
    })
    .slice(0, 100);
}

interface DirectLayoutApp {
  appId: string;
  profile: ConnectionProfile;
  metadata: Record<string, unknown>;
  model: { definition: IntakeDefinition; layout: LayoutDefinition };
  saved?: SavedIntake;
}

async function findLayoutAppId(
  intakes: FmWebIntakeService,
  layoutName: string
): Promise<{ appId: string; existing?: SavedIntake }> {
  const base = layoutAppIdBase(layoutName);
  for (let index = 1; ; index++) {
    const candidate = suffixedAppId(base, index);
    if (starterById(candidate)) continue;
    try {
      const loaded = await intakes.loadForEditing(candidate);
      if (loaded.layout.fmLayoutName === layoutName && !isCatalogueIntakeLayout(loaded.layout.id))
        return { appId: candidate, existing: loaded };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      let definitionExists = false;
      try {
        await intakes.definitionPathForEdit(candidate);
        definitionExists = true;
      } catch (existingError) {
        if ((existingError as NodeJS.ErrnoException).code !== 'ENOENT') throw existingError;
      }
      if (!definitionExists) return { appId: candidate };
    }
  }
}

async function loadLayoutApp(
  options: { profileId: string; layoutName: string },
  deps: { intakes: FmWebIntakeService; profileStore: ProfileStore; fmClient: FMClient }
): Promise<DirectLayoutApp> {
  const profile = await deps.profileStore.getProfile(options.profileId);
  if (!profile)
    throw new Error(
      'That FileMaker connection no longer exists. Refresh the Connections view and try again.'
    );
  const metadata = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Reading fields' },
    () => deps.fmClient.getLayoutMetadata(profile, options.layoutName, { recordHistory: false })
  );
  const all = designerLayoutMetadata(options.layoutName, metadata).fields;
  if (!writableAppFields(all).length)
    throw new Error(
      `The layout "${options.layoutName}" has no writable, nonglobal fields. Choose a layout with editable fields.`
    );
  const fields = layoutAppFields(all);
  const { appId, existing } = await findLayoutAppId(deps.intakes, options.layoutName);
  if (existing) return { appId, profile, metadata, model: existing, saved: existing };
  const model = registrationAppFromFields(options.layoutName, fields, {
    id: appId,
    copy: layoutFormCopy(options.layoutName),
    portals: designerPortalMetadata(metadata)
  });
  return { appId, profile, metadata, model, saved: undefined };
}

/** Ask for the folder the app lives in. Opening one reloads the window, so what to resume is kept. */
export async function chooseAppFolder(
  context: vscode.ExtensionContext,
  resume: true | 'templates' = true
): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    'Choose a workspace folder for your FM Web app.',
    'Open Folder'
  );
  if (choice !== 'Open Folder') return;
  const folders = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: 'Use app folder'
  });
  if (!folders?.[0]) return;
  await context.globalState.update(PENDING_FIRST_RUN_KEY, resume);
  try {
    await vscode.commands.executeCommand('vscode.openFolder', folders[0]);
  } catch (error) {
    // The window did not reload, so nothing will resume it: drop the marker.
    await context.globalState.update(PENDING_FIRST_RUN_KEY, undefined);
    throw error;
  }
}

export async function createFmWebApp(
  deps: CreateAppDependencies,
  options: CreateAppOptions = {}
): Promise<void> {
  const { context, project, generator, profileStore, fmClient, snapshotStore, logger } = deps;
  const workspace = project.getWorkspaceRoot();
  if (!workspace) {
    await chooseAppFolder(context);
    return;
  }
  const assertAvailable = (): void => {
    if (!vscode.workspace.isTrusted)
      throw new Error('Trust this workspace before creating or saving an FM Web app.');
    if (project.getWorkspaceRoot() !== workspace)
      throw new Error('The workspace changed. Close this app tab and run Create FM Web App again.');
  };
  assertAvailable();
  if (FmWebAppPanel.revealIfOpen()) {
    if (options.matches)
      void vscode.window.showInformationMessage(
        'Another form is open. Save or close it, then create this one.'
      );
    return;
  }
  const intakes = new FmWebIntakeService(project);
  const directLayout =
    options.profileId && options.layoutName && !options.matches
      ? { profileId: options.profileId, layoutName: options.layoutName }
      : undefined;
  // The starter is the app's identity: it names the saved app, its file and its preview route.
  let starter: IntakeStarter | undefined;
  if (!directLayout) {
    starter = pickStarter(options.starter);
    if (options.starter && !starter) throw new Error('Choose a starter the wizard offers.');
    if (!starter && !options.changeSource) {
      const picked = await vscode.window.showQuickPick(
        intakeStarters.map((item) => ({
          label: item.label,
          description: item.description,
          starter: item
        })),
        {
          title: 'Create FM Web App · Starter',
          placeHolder: 'What kind of form are you making?',
          ignoreFocusOut: true
        }
      );
      if (!picked) return;
      starter = picked.starter;
    }
  }
  let appId: string;
  let saved: SavedIntake | undefined;
  let model: { definition: IntakeDefinition; layout: LayoutDefinition };
  let profile: ConnectionProfile | undefined;
  let mappedMetadata: Record<string, unknown> | undefined;
  let draft: ReturnType<typeof suggestPromptFields> | undefined;
  let lost: string[] = [];
  if (directLayout) {
    const direct = await loadLayoutApp(directLayout, { intakes, profileStore, fmClient });
    appId = direct.appId;
    saved = direct.saved;
    model = direct.model;
    profile = direct.profile;
    mappedMetadata = direct.metadata;
  } else {
    appId = starter?.id ?? options.appId ?? 'event-registration';
    try {
      saved = await intakes.loadForEditing(appId);
      model = saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // Missing sources are an existing app needing repair, not permission to replace its definition.
      try {
        await intakes.definitionPathForEdit(appId);
        throw new Error(
          'The saved app has a missing source layout. Open Build a Portal to repair it.',
          { cause: error }
        );
      } catch (existingError) {
        if ((existingError as NodeJS.ErrnoException).code !== 'ENOENT') throw existingError;
      }
    }
    if (saved && options.changeSource && saved.definition.layoutId !== saved.layout.id) {
      throw new Error(
        'The saved form and source layout IDs differ. In Build a Portal, select this starter and choose Open source layout. ' +
          `Set the layout JSON's "id" to "${saved.definition.layoutId}" (the ID in the filename), save the file, and try switching fields again.`
      );
    }
    if (starter && options.matches && options.profileId && options.layoutName) {
      if (saved) {
        const proceed = 'Open new draft';
        const choice = await vscode.window.showWarningMessage(
          `Start ${starter.label} over with these fields?`,
          {
            modal: true,
            detail:
              'You already have a saved form from this template. It stays as it is until you save the new draft.'
          },
          proceed
        );
        if (choice !== proceed) return;
      }
      profile = await profileStore.getProfile(options.profileId);
      if (!profile) throw new Error('That FileMaker connection no longer exists. Choose another.');
      mappedMetadata = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Reading fields' },
        () => fmClient.getLayoutMetadata(profile!, options.layoutName!, { recordHistory: false })
      );
      model = templateApp(
        starter,
        options.layoutName,
        designerLayoutMetadata(options.layoutName, mappedMetadata).fields,
        options.matches,
        designerPortalMetadata(mappedMetadata),
        options.publicRecords === true
      );
    } else if (!saved || options.changeSource) {
      const source = options.source
        ? { value: options.source }
        : await vscode.window.showQuickPick(
            [
              {
                label: 'Try sample fields',
                description: 'Start immediately without a FileMaker connection',
                value: 'sample'
              },
              {
                label: 'Use FileMaker fields',
                description: 'Choose a connection, layout and fields',
                value: 'filemaker'
              },
              {
                label: 'Draft form from a prompt',
                description: 'Describe a form and review suggested FileMaker fields',
                value: 'draft'
              }
            ],
            {
              title: 'Create FM Web App · Data',
              placeHolder: 'Where should the form fields come from?',
              ignoreFocusOut: true
            }
          );
      if (!source) return;
      if (source.value === 'sample') {
        const example = starter?.example() ?? eventRegistrationExample();
        if (!starter && options.appId) {
          const layoutId = randomUUID();
          const sampleCopy = layoutFormCopy(options.title ?? example.definition.title);
          const sampleLayout: LayoutDefinition = {
            ...example.layout,
            id: layoutId,
            name: sampleCopy.title
          };
          delete sampleLayout.fmLayoutName;
          model = {
            definition: {
              ...example.definition,
              ...sampleCopy,
              id: appId,
              layoutId
            },
            layout: sampleLayout
          };
        } else model = example;
      } else {
        const profiles = await profileStore.listProfiles();
        if (!profiles.length) {
          const answer = await vscode.window.showInformationMessage(
            'Add a FileMaker connection to choose its fields.',
            'Add Connection'
          );
          if (answer !== 'Add Connection') return;
          await vscode.commands.executeCommand('filemakerDataApiTools.addConnectionProfile', {
            continueToFmWebApp: true,
            ...(source.value === 'draft' ? { draft: true } : {}),
            ...(starter ? { starter: starter.id } : {}),
            ...(options.appId ? { appId: options.appId } : {}),
            ...(options.title ? { title: options.title } : {})
          });
          return;
        }
        // A list of fields does not say which one holds the customer's address, so this way of making
        // the form cannot set up sign-in. Say so before the form is made without it.
        if (!saved && starter?.example().definition.views?.customerEmailFieldId) {
          const template = 'Choose a Template';
          const without = 'Continue without sign-in';
          const choice = await vscode.window.showInformationMessage(
            `${starter.label}: do you want customers to sign in?`,
            {
              modal: true,
              detail:
                'Choose a Template sets up customer sign-in and the pages where customers see their own records. Picking fields from a list makes only the request form.'
            },
            template,
            without
          );
          if (choice === template)
            await vscode.commands.executeCommand('filemakerDataApiTools.chooseTemplate');
          if (choice !== without) return;
        }
        const picked = await vscode.window.showQuickPick(
          profiles.map((item) => ({ label: item.name, description: item.database, profile: item })),
          {
            title: 'Create FM Web App · Connection',
            placeHolder: 'Choose the FileMaker solution',
            ignoreFocusOut: true
          }
        );
        if (!picked) return;
        profile = picked.profile;
        const layouts = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'Reading FileMaker layouts' },
          () => fmClient.listLayouts(profile!)
        );
        const selected = await vscode.window.showQuickPick(
          layouts.map((name) => ({ label: name, name })),
          {
            title: 'Create FM Web App · Layout',
            placeHolder: 'Choose the layout containing the fields',
            ignoreFocusOut: true
          }
        );
        if (!selected) return;
        const metadata = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'Reading fields' },
          () => fmClient.getLayoutMetadata(profile!, selected.name, { recordHistory: false })
        );
        mappedMetadata = metadata;
        const all = designerLayoutMetadata(selected.name, metadata).fields;
        const writable = writableAppFields(all);
        if (!writable.length)
          throw new Error(
            'This layout has no writable, nonglobal fields. Choose a layout with editable fields.'
          );
        if (source.value === 'draft') {
          const prompt = await vscode.window.showInputBox({
            title: 'Draft form from a prompt',
            prompt: 'Describe the fields you want. Suggestions use this layout’s field names.',
            placeHolder: 'Require attendee name and email, add an optional session',
            ignoreFocusOut: true,
            validateInput: (value) =>
              !value.trim()
                ? 'Describe at least one field.'
                : value.length > MAX_FORM_PROMPT_LENGTH
                  ? 'Use 2,000 characters or fewer.'
                  : undefined
          });
          if (!prompt?.trim() || prompt.length > MAX_FORM_PROMPT_LENGTH) return;
          draft = suggestPromptFields(prompt, writable);
        }
        // A saved form whose signature was turned off keeps it off, whichever layout it moves to.
        const before =
          saved && options.changeSource
            ? saved.definition.fields.filter((field) => field.kind === 'file')
            : [];
        const signs =
          starter?.example().definition.fields.some((field) => field.signature) &&
          (!before.length || before.some((field) => field.signature));
        const suggested = new Map(draft?.fields.map((item) => [item.field.name, item]));
        const suggestedFields = draft?.fields.map((item) => item.field) ?? [];
        // Container fields come last, for a file upload: the visitor's file goes into the container.
        const containers = new Set(containerAppFields(all).map((field) => field.name));
        const ordered = [
          ...suggestedFields,
          ...writable.filter((field) => !suggested.has(field.name)),
          ...containerAppFields(all).filter((field) => !suggested.has(field.name))
        ];
        const fields = await vscode.window.showQuickPick(
          ordered.map((field) => ({
            label: field.name,
            description: suggested.has(field.name)
              ? 'Suggested'
              : containers.has(field.name)
                ? signs
                  ? 'Container · can hold the signature'
                  : 'Container · for a file upload'
                : (field.type ?? 'Text'),
            picked: draft
              ? suggested.has(field.name)
              : /^(?:full[ _]?name|first[ _]?name|last[ _]?name|email(?:[ _]?address)?|session|notes)$/i.test(
                  field.name.trim()
                ),
            field
          })),
          {
            title: draft ? 'Review suggested FileMaker fields' : 'Create FM Web App · Fields',
            placeHolder:
              draft && !suggested.size
                ? 'No confident matches. Choose the FileMaker fields for your form.'
                : 'Select 1–100 writable fields.',
            canPickMany: true,
            ignoreFocusOut: true
          }
        );
        if (!fields) return;
        model = registrationAppFromFields(
          selected.name,
          fields.map((item) => item.field),
          {
            id: appId,
            copy:
              (starter && { ...starter.copy, successMessage: RECEIVED_MESSAGE }) ??
              (options.appId ? layoutFormCopy(options.title ?? selected.name) : undefined),
            portals: designerPortalMetadata(metadata)
          }
        );
        // A starter that asks for a signature needs one container for it; the rest take files. A
        // saved form on the same layout already knows which one.
        const files = model.definition.fields.filter((field) => field.kind === 'file');
        const known =
          saved?.layout.fmLayoutName === selected.name &&
          before.some(
            (field) =>
              field.signature && files.some((file) => file.fmFieldName === field.fmFieldName)
          );
        // The only container left may be an upload the form already had: it stays an upload.
        const upload =
          files.length === 1 &&
          saved?.layout.fmLayoutName === selected.name &&
          before.some((field) => field.fmFieldName === files[0]!.fmFieldName);
        if (signs && files.length && !known && !upload) {
          const signature =
            files.length === 1
              ? files[0]!
              : (
                  await vscode.window.showQuickPick(
                    files.map((field) => ({ label: field.fmFieldName, field })),
                    {
                      title: 'Create FM Web App · Signature',
                      placeHolder:
                        'Choose the container that holds the signature. The others take files.',
                      ignoreFocusOut: true
                    }
                  )
                )?.field;
          if (!signature) return;
          signature.signature = true;
        }
      }
    }
  }
  if (saved && options.changeSource) {
    const previous = saved;
    const sameLayout = previous.layout.fmLayoutName === model!.layout.fmLayoutName;
    const related = sameLayout ? previous.definition.related : undefined;
    // Sample fields keep the starter's own identifiers; picked ones are only numbered by position.
    let fields = profile
      ? fieldsForSavedForm(previous.definition, model!.definition.fields, sameLayout)
      : model!.definition.fields;
    // The saved form's steps stay, but a new field names no step yet: it starts on the first one,
    // and a step the new fields leave empty goes, so the form the editor opens can be saved as it is.
    let pages = previous.definition.pages;
    if (pages) {
      const known = new Set(pages.map((page) => page.id));
      fields = fields.map((field) =>
        field.pageId && known.has(field.pageId) ? field : { ...field, pageId: pages![0]!.id }
      );
      pages = pages.filter(
        (page) =>
          fields.some((field) => field.pageId === page.id) ||
          (related ?? []).some((group) => group.pageId === page.id)
      );
    }
    const settled = dropLostReferences(
      { ...previous.definition, layoutId: model!.layout.id, related, pages, fields },
      previous.definition.fields
    );
    lost = settled.lost;
    model = { ...model!, definition: settled.definition };
  }
  if (draft) {
    if (draft.title) model!.definition.title = draft.title;
    const suggested = new Map(draft.fields.map((item) => [item.field.name, item]));
    for (const field of model!.definition.fields) {
      const suggestion = suggested.get(field.fmFieldName);
      if (suggestion?.required !== undefined)
        field.required = suggestion.field.required === true || suggestion.required;
    }
  }
  assertAvailable();
  // Both generated and synthetic forms use the sample environment. Only the
  // catalogue layout ID identifies a saved sample, even if the layout names match.
  if (
    saved &&
    options.changeSource &&
    profile &&
    saved.layout.id === starterById(appId)?.example().layout.id
  ) {
    // Every question of the starter is paired with a FileMaker field the developer confirms, or
    // left out on purpose. A suggestion is only a suggestion until it is picked.
    const targets = model!.definition.fields;
    const suggestions = suggestStarterPairs(saved.definition, targets);
    const pairs: StarterPair[] = [];
    const taken = new Set<string>();
    for (const input of saved.definition.fields) {
      const suggestion = suggestions.find((item) => item.inputId === input.id);
      const usable = targets.filter(
        (target) => !taken.has(target.id) && targetFits(input, target).ok
      );
      const ordered = [
        ...usable.filter((target) => target.id === suggestion?.targetId),
        ...usable.filter((target) => target.id !== suggestion?.targetId)
      ];
      const picked = await vscode.window.showQuickPick(
        [
          ...ordered.map((target) => ({
            label: target.fmFieldName,
            description:
              target.id === suggestion?.targetId
                ? 'Suggested for this question'
                : target.kind === 'file'
                  ? 'Container field'
                  : target.kind,
            detail:
              target.id === suggestion?.targetId
                ? suggestion?.reason === 'exact-name'
                  ? 'The FileMaker field has the same name as this question.'
                  : 'The closest field name for this question.'
                : undefined,
            target
          })),
          {
            label: 'Leave this question out',
            description: 'The question is not asked, and nothing is stored for it',
            target: undefined
          }
        ],
        {
          title: `Switch to FileMaker fields · ${input.label}`,
          placeHolder: 'Which FileMaker field answers this question?',
          ignoreFocusOut: true
        }
      );
      if (!picked) return;
      if (picked.target) {
        taken.add(picked.target.id);
        pairs.push({ inputId: input.id, targetId: picked.target.id });
      }
    }
    const review = prepareStarterSwitch(
      saved.definition,
      model!.definition,
      saved.layout.fmLayoutName === model!.layout.fmLayoutName,
      pairs
    );
    if (review.blocked.length) {
      await vscode.window.showErrorMessage(
        'This switch cannot go on yet. ' + review.blocked.join(' ')
      );
      return;
    }
    const proceed = 'Open draft';
    const choice = await vscode.window.showWarningMessage(
      'Switch this starter to FileMaker fields?',
      {
        modal: true,
        detail:
          review.detail +
          '\n\n' +
          review.review.join('\n') +
          '\n\nReview the draft before saving. Your saved app stays unchanged until you save.'
      },
      proceed
    );
    if (choice !== proceed) return;
    assertAvailable();
    model!.definition = review.definition;
  } else if (lost.length) {
    const proceed = 'Open draft';
    const choice = await vscode.window.showWarningMessage(
      'Some settings need fields that are no longer on this form',
      {
        modal: true,
        detail:
          lost.join('\n') +
          '\n\nReview the draft before saving. Your saved app stays unchanged until you save.'
      },
      proceed
    );
    if (choice !== proceed) return;
    assertAvailable();
  }
  let preparedProfile = false;
  let capturedSnapshot = false;
  const selectedModel = model!;
  let currentActiveProfileId =
    (await project.readProjectConfig?.())?.activeProfileId ?? profileStore.getActiveProfileId?.();
  const switchedConnection = Boolean(
    saved &&
    !options.changeSource &&
    !options.matches &&
    profile &&
    currentActiveProfileId &&
    currentActiveProfileId !== profile.id
  );
  const reusableCheck =
    switchedConnection && selectedModel.layout.fmLayoutName && mappedMetadata
      ? checkPortalAgainstSchema({
          definition: selectedModel.definition,
          layoutName: selectedModel.layout.fmLayoutName,
          current: {
            supported: true,
            fromCache: false,
            fields: [],
            metadata: mappedMetadata
          },
          offlineMode: false
        })
      : undefined;
  const connectionNotice = switchedConnection
    ? reusableCheck?.issues.length
      ? `Reopened with FileMaker connection "${profile!.name}". This saved form maps fields that do not match "${profile!.name}" (${reusableCheck.issues.map((issue) => issue.fieldName).join(', ')}); choose FileMaker fields to remap it, or save to switch the active connection.`
      : `Reopened with FileMaker connection "${profile!.name}". Save to switch this project’s active FileMaker connection to "${profile!.name}".`
    : undefined;
  FmWebAppPanel.open(
    context,
    selectedModel.definition,
    selectedModel.layout,
    {
      initiallyUnsaved:
        !saved || options.changeSource === true || Boolean(options.matches) || switchedConnection,
      ...(connectionNotice ? { connectionNotice } : {}),
      assertAvailable,
      save: async (definition) => {
        assertAvailable();
        const layoutChanged = !saved || saved.layout.id !== selectedModel.layout.id;
        const needsProfileBind =
          Boolean(profile) && (layoutChanged || currentActiveProfileId !== profile!.id);
        if (needsProfileBind && !preparedProfile) {
          await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: 'Preparing the FM Web app' },
            async () => {
              await project.setActiveProfile(profile!.id);
              await project.syncMetadata(profile!);
            }
          );
          preparedProfile = true;
          currentActiveProfileId = profile!.id;
          assertAvailable();
        }
        saved = !saved
          ? await intakes.createApp(definition, selectedModel.layout)
          : layoutChanged
            ? await intakes.saveApp(definition, saved.revision, selectedModel.layout)
            : await intakes.saveApp(definition, saved.revision);
        // Record the layout metadata this mapping was built from (or rebound to, when every
        // mapped field matches the selected connection), so the publish dry run can compare a
        // later server read against the exact saved baseline.
        if (
          (layoutChanged || preparedProfile) &&
          !capturedSnapshot &&
          profile &&
          selectedModel.layout.fmLayoutName &&
          mappedMetadata
        ) {
          const compatibleOnConnection =
            layoutChanged ||
            checkPortalAgainstSchema({
              definition,
              layoutName: selectedModel.layout.fmLayoutName,
              current: {
                supported: true,
                fromCache: false,
                fields: [],
                metadata: mappedMetadata
              },
              offlineMode: false
            }).issues.length === 0;
          if (compatibleOnConnection) {
            try {
              await snapshotStore.captureSnapshot({
                profileId: profile.id,
                layout: selectedModel.layout.fmLayoutName,
                source: 'auto',
                metadata: mappedMetadata
              });
              capturedSnapshot = true;
            } catch (error) {
              logger.warn('Could not record the schema snapshot for this form mapping.', {
                error: error instanceof Error ? error.message : String(error)
              });
            }
          }
        }
      },
      changeSource: async (source: 'filemaker' | 'draft' | 'sample' = 'filemaker') => {
        await vscode.commands.executeCommand('filemakerDataApiTools.createFmWebApp', {
          source,
          changeSource: true,
          ...(starter
            ? { starter: starter.id }
            : {
                appId,
                ...(selectedModel.definition.title ? { title: selectedModel.definition.title } : {})
              })
        });
      },
      run: async (action) => {
        assertAvailable();
        if (action === 'filemaker')
          await vscode.commands.executeCommand('filemakerDataApiTools.startFmWebPreviewServer', {
            intakeId: appId,
            registrationMode: 'filemaker'
          });
        else if (action === 'preview')
          await vscode.commands.executeCommand('filemakerDataApiTools.startFmWebPreviewServer', {
            intakeId: appId
          });
        else if (action === 'layout')
          await vscode.commands.executeCommand('filemakerDataApiTools.openLayoutMode', {
            layoutId: selectedModel.layout.id
          });
        else {
          await vscode.commands.executeCommand('filemakerDataApiTools.generateFmWebNextApp');
          await vscode.commands.executeCommand(
            'revealInExplorer',
            vscode.Uri.file(generator.getGeneratedRuntimeRoot())
          );
        }
      }
    },
    draft
  );
}
