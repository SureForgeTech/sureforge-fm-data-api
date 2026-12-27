import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import path from 'path';
import { tmpdir } from 'os';
import * as vscode from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  eventRegistrationExample,
  intakeDefinitionSchema,
  intakeStarters,
  membershipSignupExample,
  type feedbackRequestExample
} from '@fmweb/shared';
import { createFmWebApp, PENDING_FIRST_RUN_KEY } from '../../src/commands/createFmWebApp';
import { FmWebAppPanel, type AppEditorActions } from '../../src/webviews/fmWebApp';
import { FmWebIntakeService } from '../../src/services/fmWebIntakeService';
import { editableRelatedGroups, registrationAppFromFields } from '../../src/services/fmWebAppModel';
let root: string;
let open: ReturnType<typeof vi.spyOn>;
function fixture() {
  let activeProfileId: string | undefined;
  const project = {
    getWorkspaceRoot: (): string | undefined => root,
    getProjectRoot: () => path.join(root, '.fmweb'),
    getLayoutsDirPath: () => path.join(root, '.fmweb', 'layouts'),
    isWorkspaceTrusted: () => true,
    ensureProjectInitialized: vi.fn(async () => {
      await mkdir(path.join(root, '.fmweb', 'layouts'), { recursive: true });
      return {} as never;
    }),
    readProjectConfig: vi.fn(async () =>
      activeProfileId ? ({ activeProfileId } as never) : undefined
    ),
    setActiveProfile: vi.fn(async (profileId: string) => {
      activeProfileId = profileId;
    }),
    syncMetadata: vi.fn(async () => undefined)
  };
  const fmClient = {
    listLayouts: vi.fn(async () => [' Registrations ']),
    getLayoutMetadata: vi.fn(async () => ({
      fieldMetaData: [
        { name: ' Full Name ', type: 'normal', result: 'text' },
        { name: 'Email', type: 'normal', result: 'text' },
        { name: 'Calc', type: 'calculation', result: 'number' },
        { name: 'Global', type: 'normal', result: 'text', global: true }
      ]
    }))
  };
  const profile = { id: 'profile', name: 'Dev', database: 'Events' };
  const context = {
    extensionUri: { fsPath: '/extension' },
    subscriptions: [],
    globalState: { get: vi.fn(), update: vi.fn(async () => undefined) }
  };
  const deps = {
    context,
    project,
    generator: { getGeneratedRuntimeRoot: () => path.join(root, '.fmweb/generated/runtime-next') },
    profileStore: {
      listProfiles: vi.fn(async () => [profile]),
      getProfile: vi.fn(async (id: string) => (id === profile.id ? profile : undefined)),
      getActiveProfileId: vi.fn(() => activeProfileId)
    },
    fmClient,
    snapshotStore: { captureSnapshot: vi.fn(async () => ({})) },
    logger: { warn: vi.fn() }
  };
  return { deps, project, fmClient, context };
}
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'fm-create-flow-'));
  vi.clearAllMocks();
  (vscode.workspace as { isTrusted: boolean }).isTrusted = true;
  vi.spyOn(FmWebAppPanel, 'revealIfOpen').mockReturnValue(false);
  open = vi.spyOn(FmWebAppPanel, 'open').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});
function actions(): AppEditorActions {
  return open.mock.calls[0]![3] as AppEditorActions;
}
type Picker = { label?: string; value?: string; picked?: boolean };
/**
 * Answer each QuickPick in turn. The first pick of a step names the wanted label;
 * the steps after it (connection, layout) take their first item.
 */
function pickSequence(wanted: string[]) {
  let index = 0;
  vi.mocked(vscode.window.showQuickPick).mockImplementation(async (items, options) => {
    const choices = items as unknown as Picker[];
    if (options?.canPickMany) return choices as never;
    const wantedLabel = wanted[index++];
    if (!wantedLabel) return choices[0] as never;
    return (choices.find((item) => item.label === wantedLabel) ?? choices[0]) as never;
  });
}
function pickFileMaker() {
  pickSequence(['Event Registration', 'Use FileMaker fields']);
}
const directLayoutMetadata = {
  fieldMetaData: [
    { name: 'Email', type: 'normal', result: 'text' },
    { name: 'Full Name', type: 'normal', result: 'text' },
    { name: 'Calc', type: 'calculation', result: 'number' },
    { name: 'Global', type: 'normal', result: 'text', global: true },
    { name: 'Headshot', type: 'normal', result: 'container' },
    { name: 'Notes', type: 'normal', result: 'text' }
  ],
  portalMetaData: {
    'Phone Numbers': [
      { name: 'Phone Numbers::Number', type: 'normal', result: 'text' },
      { name: 'Phone Numbers::Type', type: 'normal', result: 'text' },
      { name: 'Phone Numbers::Calculated', type: 'calculation', result: 'text' },
      { name: 'Phone Numbers::Global', type: 'normal', result: 'text', global: true }
    ]
  }
};
describe('Create FM Web App production controller', () => {
  describe('changing the fields of a saved form with customer sign-in', () => {
    type Definition = ReturnType<typeof eventRegistrationExample>['definition'];
    const names = (...list: string[]) => ({
      fieldMetaData: list.map((name) => ({ name, type: 'normal', result: 'text' }))
    });
    const drafted = () => open.mock.calls.at(-1)![1] as Definition;
    /** Picked from a list, so fields are numbered by position, with sign-in turned on after. */
    const saveForm = async (deps: unknown, fmClient: { getLayoutMetadata: unknown }) => {
      const read = fmClient.getLayoutMetadata as ReturnType<typeof vi.fn>;
      read.mockResolvedValue(names('Email', 'Subject', 'Details'));
      pickSequence([]);
      vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce(
        'Continue without sign-in' as never
      );
      await createFmWebApp(deps as never, { source: 'filemaker', starter: 'customer-portal' });
      const [email, subject, details] = drafted().fields.map((field) => field.id);
      await (open.mock.calls.at(-1)![3] as AppEditorActions).save(
        intakeDefinitionSchema.parse({
          ...drafted(),
          description: 'Send a request, or sign in to see the ones you sent.',
          confirmation: {
            addressFieldId: email,
            subject: 'Got it',
            body: `About {${subject}}: thanks`
          },
          views: {
            list: { fields: [subject], access: 'customer' },
            detail: { fields: [subject, details], access: 'customer' },
            customerEmailFieldId: email
          }
        })
      );
      return read;
    };
    const change = (deps: unknown) =>
      createFmWebApp(deps as never, {
        source: 'filemaker',
        changeSource: true,
        starter: 'customer-portal'
      });
    const named = (definition: Definition, id?: string) =>
      definition.fields.find((field) => field.id === id)?.fmFieldName;

    it('keeps sign-in on the same FileMaker field when fields are added before it', async () => {
      const { deps, fmClient } = fixture();
      const read = await saveForm(deps, fmClient);
      read.mockResolvedValue(names('Staff Email', 'Email', 'Subject', 'Details'));
      await change(deps);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      const definition = intakeDefinitionSchema.parse(drafted());
      expect(definition.fields.map((field) => field.fmFieldName)).toEqual([
        'Staff Email',
        'Email',
        'Subject',
        'Details'
      ]);
      expect(named(definition, definition.views?.customerEmailFieldId)).toBe('Email');
      expect(definition.views?.list?.fields.map((id) => named(definition, id))).toEqual([
        'Subject'
      ]);
      expect(definition.description).toContain('sign in');
    });

    it('takes a removed question out of the confirmation email and says so', async () => {
      const { deps, fmClient } = fixture();
      const read = await saveForm(deps, fmClient);
      read.mockResolvedValue(names('Email', 'Details'));
      const warning = vi.mocked(vscode.window.showWarningMessage);
      warning.mockResolvedValueOnce('Open draft' as never);
      await change(deps);
      expect((warning.mock.calls[0]![1] as vscode.MessageOptions).detail).toContain(
        'The confirmation email no longer includes “Subject”.'
      );
      expect(drafted().confirmation?.body).toBe('About : thanks');
    });

    it('says sign-in is turned off when its address is gone, and stops offering it', async () => {
      const { deps, fmClient } = fixture();
      const read = await saveForm(deps, fmClient);
      read.mockResolvedValue(names('Staff Email', 'Subject', 'Details'));
      const opened = open.mock.calls.length;
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);
      await change(deps);
      expect(open.mock.calls).toHaveLength(opened);
      const warning = vi.mocked(vscode.window.showWarningMessage);
      expect((warning.mock.calls[0]![1] as vscode.MessageOptions).detail).toContain(
        'Customer sign-in is turned off.'
      );
      warning.mockResolvedValueOnce('Open draft' as never);
      await change(deps);
      const definition = intakeDefinitionSchema.parse(drafted());
      expect(definition.views).toBeUndefined();
      expect(definition.description).toBe('Send a request.');
    });
  });
  it('says the field list cannot set up customer sign-in, and offers the way that can', async () => {
    const { deps, fmClient } = fixture();
    const ask = vi.mocked(vscode.window.showInformationMessage);
    const create = () =>
      createFmWebApp(deps as never, { source: 'filemaker', starter: 'customer-portal' });
    pickSequence([]);
    ask.mockResolvedValueOnce('Choose a Template' as never);
    await create();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.chooseTemplate'
    );
    ask.mockResolvedValueOnce(undefined);
    await create();
    expect(fmClient.listLayouts).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce('Continue without sign-in' as never);
    await create();
    const definition = open.mock.calls[0]![1] as Record<string, unknown>;
    expect(definition.views).toBeUndefined();
    expect(definition.description).toBe('Send a request.');
  });
  it('asks which of several containers holds the signature, and leaves other forms their uploads', async () => {
    const { deps, fmClient } = fixture();
    const text = { name: 'Email', type: 'normal', result: 'text' };
    const container = (name: string) => ({ name, type: 'normal', result: 'container' });
    const layout = (...names: string[]) =>
      fmClient.getLayoutMetadata.mockResolvedValue({
        fieldMetaData: [text, ...names.map(container)]
      } as never);
    const pick = vi.mocked(vscode.window.showQuickPick);
    const marks = () =>
      intakeDefinitionSchema
        .parse(open.mock.calls.at(-1)![1])
        .fields.filter((field) => field.kind === 'file')
        .map((field) => [field.fmFieldName, field.signature]);
    const described = () =>
      pick.mock.calls
        .flatMap(([items]) => items as unknown as Array<{ label: string; description?: string }>)
        .filter((item) => item.label === 'CV' && item.description)
        .at(-1)?.description;

    layout('CV');
    pickSequence([]);
    await createFmWebApp(deps as never, { source: 'filemaker', starter: 'contact-form' });
    expect(marks()).toEqual([['CV', undefined]]);
    expect(described()).toBe('Container · for a file upload');

    layout('CV', 'Mark');
    pick.mockImplementation(async (items, options) => {
      const choices = items as unknown as Picker[];
      if (options?.canPickMany) return choices as never;
      if (options?.title?.includes('Signature'))
        return choices.find((item) => item.label === 'Mark') as never;
      return choices[0] as never;
    });
    await createFmWebApp(deps as never, { source: 'filemaker', starter: 'signed-form' });
    expect(marks()).toEqual([
      ['CV', undefined],
      ['Mark', true]
    ]);
    expect(described()).toBe('Container · can hold the signature');

    // Turned off in the editor and saved: another layout does not turn it back on.
    const definition = intakeDefinitionSchema.parse(open.mock.calls.at(-1)![1]);
    await (open.mock.calls.at(-1)![3] as AppEditorActions).save(
      intakeDefinitionSchema.parse({
        ...definition,
        fields: definition.fields.map((field) => ({ ...field, signature: undefined }))
      })
    );
    layout('Ink');
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Open draft' as never);
    await createFmWebApp(deps as never, {
      source: 'filemaker',
      changeSource: true,
      starter: 'signed-form'
    });
    expect(marks()).toEqual([['Ink', undefined]]);
  });
  it('settles which container signs when the fields of a signed form change', async () => {
    const { deps, fmClient } = fixture();
    const layout = (...names: string[]) =>
      fmClient.getLayoutMetadata.mockResolvedValue({
        fieldMetaData: [
          { name: 'Email', type: 'normal', result: 'text' },
          ...names.map((name) => ({ name, type: 'normal', result: 'container' }))
        ]
      } as never);
    const pick = vi.mocked(vscode.window.showQuickPick);
    let asked = 0;
    const signWith = (wanted?: string) =>
      pick.mockImplementation(async (items, options) => {
        const choices = items as unknown as Picker[];
        if (options?.canPickMany) return choices as never;
        if (!options?.title?.includes('Signature')) return choices[0] as never;
        asked++;
        return choices.find((item) => item.label === wanted) as never;
      });
    const marks = () =>
      intakeDefinitionSchema
        .parse(open.mock.calls.at(-1)![1])
        .fields.filter((field) => field.kind === 'file')
        .map((field) => [field.fmFieldName, field.signature]);
    const warn = vi.mocked(vscode.window.showWarningMessage);
    warn.mockResolvedValue('Open draft' as never);
    const again = () =>
      createFmWebApp(deps as never, {
        source: 'filemaker',
        changeSource: true,
        starter: 'signed-form'
      });

    // Closing the question makes nothing.
    layout('CV', 'Mark');
    signWith(undefined);
    await createFmWebApp(deps as never, { source: 'filemaker', starter: 'signed-form' });
    expect(asked).toBe(1);
    expect(open).not.toHaveBeenCalled();

    signWith('Mark');
    await createFmWebApp(deps as never, { source: 'filemaker', starter: 'signed-form' });
    await (open.mock.calls.at(-1)![3] as AppEditorActions).save(
      intakeDefinitionSchema.parse(open.mock.calls.at(-1)![1])
    );

    // The saved form already knows, so nobody is asked again.
    asked = 0;
    layout('CV', 'Mark', 'Extra');
    await again();
    expect(asked).toBe(0);
    expect(marks()).toEqual([
      ['CV', undefined],
      ['Mark', true],
      ['Extra', undefined]
    ]);

    // Its container is gone: an upload the form already had can be chosen instead.
    layout('CV', 'New');
    signWith('CV');
    await again();
    expect(marks()).toEqual([
      ['CV', true],
      ['New', undefined]
    ]);

    // Only that upload is left: it stays an upload, and the loss is said.
    warn.mockClear();
    layout('CV');
    await again();
    expect(marks()).toEqual([['CV', undefined]]);
    expect(JSON.stringify(warn.mock.calls)).toContain('no longer asks for a signature');
  });
  it('keeps the signature question when a signed form is made from a list of fields', async () => {
    const { deps, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValue({
      fieldMetaData: [
        { name: 'Email', type: 'normal', result: 'text' },
        { name: 'Mark', type: 'normal', result: 'container' }
      ]
    } as never);
    pickSequence([]);
    await createFmWebApp(deps as never, { source: 'filemaker', starter: 'signed-form' });
    const definition = intakeDefinitionSchema.parse(open.mock.calls[0]![1]);
    expect(definition.fields.find((field) => field.fmFieldName === 'Mark')).toMatchObject({
      kind: 'file',
      signature: true
    });
    // The saved form keeps its signature box when it moves to another layout.
    await (open.mock.calls[0]![3] as AppEditorActions).save(definition);
    fmClient.getLayoutMetadata.mockResolvedValue({
      fieldMetaData: [
        { name: 'Signed By', type: 'normal', result: 'text' },
        { name: 'Ink', type: 'normal', result: 'container' }
      ]
    } as never);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Open draft' as never);
    await createFmWebApp(deps as never, {
      source: 'filemaker',
      changeSource: true,
      starter: 'signed-form'
    });
    const moved = intakeDefinitionSchema.parse(open.mock.calls.at(-1)![1]);
    expect(moved.fields.find((field) => field.fmFieldName === 'Ink')?.signature).toBe(true);
  });
  it('preselects prompt matches from the chosen layout and opens a draft without saving or starting preview', async () => {
    const { deps, project, fmClient } = fixture();
    vi.mocked(vscode.window.showInputBox).mockResolvedValue(
      'Require attendee name and email, add optional session'
    );
    let step = 0;
    vi.mocked(vscode.window.showQuickPick).mockImplementation(async (items, options) => {
      const choices = items as unknown as Array<Picker & { picked?: boolean }>;
      if (options?.canPickMany) {
        expect(choices.map(({ label, picked }) => [label, picked])).toEqual([
          [' Full Name ', true],
          ['Email', true]
        ]);
        return choices.filter((item) => item.picked) as never;
      }
      if (step++ === 0)
        return (choices.find((item) => item.label === 'Event Registration') ?? choices[0]) as never;
      return (choices.find((item) => item.label === 'Draft form from a prompt') ??
        choices[0]) as never;
    });
    await createFmWebApp(deps as never);
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(definition.fields.map((field) => [field.fmFieldName, field.required])).toEqual([
      [' Full Name ', true],
      ['Email', true]
    ]);
    expect(open.mock.calls[0]![4]).toMatchObject({
      unmatched: expect.arrayContaining([expect.stringMatching(/session/i)])
    });
    expect(project.ensureProjectInitialized).not.toHaveBeenCalled();
    expect(project.syncMetadata).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    await actions().save(definition);
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenCalledWith({
      profileId: 'profile',
      layout: ' Registrations ',
      source: 'auto',
      metadata: await fmClient.getLayoutMetadata()
    });
    await actions().run('preview');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.startFmWebPreviewServer',
      { intakeId: 'event-registration' }
    );
  });

  it('gives the same starter the same title on the sample and the FileMaker path', async () => {
    const { deps } = fixture();
    pickSequence(['Feedback or Request Form', 'Try sample fields']);
    await createFmWebApp(deps as never);
    const sampled = open.mock.calls[0]![1] as ReturnType<
      typeof feedbackRequestExample
    >['definition'];
    expect(sampled.title).toBe('Feedback or request form');
    open.mockClear();
    pickSequence(['Feedback or Request Form', 'Use FileMaker fields']);
    await createFmWebApp(deps as never);
    const fromFileMaker = open.mock.calls[0]![1] as ReturnType<
      typeof feedbackRequestExample
    >['definition'];
    expect(fromFileMaker.title).toBe('Feedback or request form');
    expect(fromFileMaker.submitLabel).toBe('Send');
    expect(fromFileMaker.id).toBe('feedback-request');
  });

  it('opens a template over the confirmed fields, and never writes before Save', async () => {
    const { deps, project, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValue(directLayoutMetadata as never);
    const options = {
      starter: 'contact-form',
      profileId: 'profile',
      layoutName: ' Web ',
      matches: { name: 'Full Name', message: 'Notes' }
    };
    await createFmWebApp(deps as never, options);
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    const [, definition, layout, editor] = open.mock.calls[0]! as unknown as [
      unknown,
      { id: string; fields: Array<{ id: string; fmFieldName: string }> },
      { fmLayoutName: string },
      AppEditorActions
    ];
    expect(definition.id).toBe('contact-form');
    expect(definition.fields.map((field) => [field.id, field.fmFieldName])).toEqual([
      ['name', 'Full Name'],
      ['message', 'Notes']
    ]);
    expect(layout.fmLayoutName).toBe(' Web ');
    expect(editor.initiallyUnsaved).toBe(true);
    expect(project.setActiveProfile).not.toHaveBeenCalled();
    await editor.save(definition as never);
    expect(project.setActiveProfile).toHaveBeenCalledWith('profile');

    // A saved form is replaced only after the person agrees, and only on Save.
    open.mockClear();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);
    await createFmWebApp(deps as never, options);
    expect(open).not.toHaveBeenCalled();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Open new draft' as never);
    await createFmWebApp(deps as never, { ...options, matches: { email: 'Email' } });
    const again = open.mock.calls[0]! as unknown as (typeof open.mock.calls)[0] & unknown[];
    expect((again[1] as unknown as typeof definition).fields.map((field) => field.id)).toEqual([
      'email'
    ]);
    await actions().save(again[1] as never);
  });

  it('says so when another form is in the way of the chosen template', async () => {
    const { deps } = fixture();
    vi.mocked(FmWebAppPanel.revealIfOpen).mockReturnValue(true);
    await createFmWebApp(deps as never, {
      starter: 'contact-form',
      profileId: 'profile',
      layoutName: 'Web',
      matches: { email: 'Email' }
    });
    expect(open).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('Another form is open')
    );
  });

  it('keeps the event registration title on the FileMaker path', async () => {
    const { deps } = fixture();
    pickFileMaker();
    await createFmWebApp(deps as never);
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(definition.title).toBe('Event registration');
    expect(definition.submitLabel).toBe('Register');
    expect(definition.id).toBe('event-registration');
  });

  it('opens the editor directly from a layout with fields in layout order and its exact title', async () => {
    const { deps, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    expect(deps.profileStore.getProfile).toHaveBeenCalledWith('profile');
    expect(fmClient.getLayoutMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'profile' }),
      'Customer Intake',
      { recordHistory: false }
    );
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showInputBox).not.toHaveBeenCalled();
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    const layout = open.mock.calls[0]![2] as ReturnType<typeof eventRegistrationExample>['layout'];
    expect(definition.id).toBe('customer-intake');
    expect(definition.id).toMatch(/^[a-z][a-z0-9_-]{0,63}$/);
    expect(definition.id).not.toBe('event-registration');
    expect(definition.title).toBe('Customer Intake');
    expect(definition.successMessage).toBe('Thank you. Your submission has been received.');
    expect(layout.fmLayoutName).toBe('Customer Intake');
    expect(layout.name).toBe('Customer Intake');
    expect(definition.fields.map((field) => field.fmFieldName)).toEqual([
      'Email',
      'Full Name',
      'Headshot',
      'Notes'
    ]);
    expect(definition.fields.find((field) => field.fmFieldName === 'Headshot')?.kind).toBe('file');
    expect(
      editableRelatedGroups(definition, layout).map((group) => [
        group.portal,
        group.fields.map((field) => field.fmFieldName)
      ])
    ).toEqual([['Phone Numbers', ['Phone Numbers::Number', 'Phone Numbers::Type']]]);
    expect(open.mock.calls[0]![3]).toMatchObject({ initiallyUnsaved: true });
    await actions().changeSource?.('sample');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.createFmWebApp',
      {
        source: 'sample',
        changeSource: true,
        appId: 'customer-intake',
        title: 'Customer Intake'
      }
    );
  });

  it('changes a layout-derived form source without falling back to event-registration', async () => {
    const { deps, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    await actions().save(definition);
    open.mockClear();
    await createFmWebApp(deps as never, {
      source: 'sample',
      changeSource: true,
      appId: 'customer-intake',
      title: 'Customer Intake'
    });
    const changed = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(changed.id).toBe('customer-intake');
    expect(changed.title).toBe('Customer Intake');
    expect(changed.fields.map((field) => field.fmFieldName)).toEqual(
      eventRegistrationExample().definition.fields.map((field) => field.fmFieldName)
    );
    await actions().changeSource?.('filemaker');
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith(
      'filemakerDataApiTools.createFmWebApp',
      {
        source: 'filemaker',
        changeSource: true,
        appId: 'customer-intake',
        title: 'Customer Intake'
      }
    );
  });

  it('keeps the derived app id and title when an unsaved layout form changes source', async () => {
    const { deps, project, fmClient } = fixture();
    const service = new FmWebIntakeService(project);
    const starter = eventRegistrationExample();
    await service.createApp(starter.definition, starter.layout);
    const starterLayoutBefore = await readFile(
      path.join(root, '.fmweb/layouts', `${starter.layout.id}.layout.json`),
      'utf8'
    );
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    open.mockClear();
    await createFmWebApp(deps as never, {
      source: 'sample',
      changeSource: true,
      appId: 'customer-intake',
      title: 'Customer Intake'
    });
    const changed = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    const changedLayout = open.mock.calls[0]![2] as ReturnType<
      typeof eventRegistrationExample
    >['layout'];
    expect(changed.id).toBe('customer-intake');
    expect(changed.title).toBe('Customer Intake');
    expect(changed.successMessage).toBe('Thank you. Your submission has been received.');
    expect(changedLayout.id).not.toBe(starter.layout.id);
    expect(changedLayout.fmLayoutName).toBeUndefined();
    await actions().save(changed);
    const saved = JSON.parse(
      await readFile(path.join(root, '.fmweb/intakes/customer-intake.intake.json'), 'utf8')
    );
    expect(saved.id).toBe('customer-intake');
    expect(saved.title).toBe('Customer Intake');
    expect(saved.layoutId).toBe(changedLayout.id);
    expect(
      await readFile(path.join(root, '.fmweb/layouts', `${starter.layout.id}.layout.json`), 'utf8')
    ).toBe(starterLayoutBefore);
    expect((await service.load('event-registration')).definition.id).toBe('event-registration');
    await actions().run('preview');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.startFmWebPreviewServer',
      { intakeId: 'customer-intake' }
    );
    open.mockClear();
    pickSequence([]);
    await createFmWebApp(deps as never, {
      source: 'filemaker',
      changeSource: true,
      appId: 'customer-intake',
      title: 'Customer Intake'
    });
    const remapped = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(remapped.id).toBe('customer-intake');
    expect(remapped.successMessage).toBe('Thank you. Your submission has been received.');
  });

  it('gives a saved layout-derived form its own sample layout when switching to sample fields', async () => {
    const { deps, project, fmClient } = fixture();
    const service = new FmWebIntakeService(project);
    const starter = eventRegistrationExample();
    await service.createApp(starter.definition, starter.layout);
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    await actions().save(definition);
    open.mockClear();
    await createFmWebApp(deps as never, {
      source: 'sample',
      changeSource: true,
      appId: 'customer-intake',
      title: 'Customer Intake'
    });
    const changed = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    const changedLayout = open.mock.calls[0]![2] as ReturnType<
      typeof eventRegistrationExample
    >['layout'];
    expect(changedLayout.id).not.toBe(starter.layout.id);
    expect(changedLayout.fmLayoutName).toBeUndefined();
    await actions().save(changed);
    const saved = await service.load('customer-intake');
    expect(saved.layout.id).toBe(changedLayout.id);
    expect(saved.layout.fmLayoutName).toBeUndefined();
    expect((await service.load('event-registration')).definition.id).toBe('event-registration');
  });

  it('keeps the layout title when an unsaved layout form changes to FileMaker fields', async () => {
    const { deps, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    open.mockClear();
    pickSequence([]);
    await createFmWebApp(deps as never, {
      source: 'filemaker',
      changeSource: true,
      appId: 'customer-intake',
      title: 'Customer Intake'
    });
    const changed = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    const layout = open.mock.calls[0]![2] as ReturnType<typeof eventRegistrationExample>['layout'];
    expect(changed.id).toBe('customer-intake');
    expect(changed.title).toBe('Customer Intake');
    expect(changed.successMessage).toBe('Thank you. Your submission has been received.');
    expect(layout.name).toBe('Customer Intake');
  });

  it('derives a valid id that does not collide with a starter id', async () => {
    const { deps, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValueOnce({
      fieldMetaData: [{ name: 'Attendee', type: 'normal', result: 'text' }]
    });
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Event Registration' });
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(definition.id).toMatch(/^[a-z][a-z0-9_-]{0,63}$/);
    expect(definition.id).not.toBe('event-registration');
    expect(definition.title).toBe('Event Registration');
  });

  it('caps layout-derived forms at the 100-field total limit in layout order', async () => {
    const { deps, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValueOnce({
      fieldMetaData: Array.from({ length: 105 }, (_, index) => ({
        name: `Field ${String(index + 1).padStart(3, '0')}`,
        type: 'normal',
        result: 'text'
      }))
    });
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Large Layout' });
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(definition.fields).toHaveLength(100);
    expect(definition.fields[0]?.fmFieldName).toBe('Field 001');
    expect(definition.fields[99]?.fmFieldName).toBe('Field 100');
  });

  it('saves and previews a layout-derived app under its derived id and records its schema snapshot', async () => {
    const { deps, fmClient, project } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    await actions().save(definition);
    const saved = JSON.parse(
      await readFile(path.join(root, '.fmweb/intakes/customer-intake.intake.json'), 'utf8')
    );
    expect(saved.id).toBe('customer-intake');
    expect(saved.title).toBe('Customer Intake');
    expect(project.setActiveProfile).toHaveBeenCalledWith('profile');
    expect(project.syncMetadata).toHaveBeenCalledOnce();
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenCalledWith({
      profileId: 'profile',
      layout: 'Customer Intake',
      source: 'auto',
      metadata: directLayoutMetadata
    });
    await actions().run('preview');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.startFmWebPreviewServer',
      { intakeId: 'customer-intake' }
    );
  });

  it('explains a layout with no writable fields and writes nothing', async () => {
    const { deps, project, fmClient } = fixture();
    fmClient.getLayoutMetadata.mockResolvedValueOnce({
      fieldMetaData: [
        { name: 'Calc', type: 'calculation', result: 'number' },
        { name: 'Global', type: 'normal', result: 'text', global: true },
        { name: 'Photo', type: 'normal', result: 'container' }
      ]
    });
    await expect(
      createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Read Only' })
    ).rejects.toThrow(/no writable, nonglobal fields/i);
    expect(open).not.toHaveBeenCalled();
    expect(project.ensureProjectInitialized).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    await expect(
      readFile(path.join(root, '.fmweb/intakes/read-only.intake.json'), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps a saved app of a different layout and uses a fresh suffixed id', async () => {
    const { deps, project, fmClient } = fixture();
    const service = new FmWebIntakeService(project);
    const existing = registrationAppFromFields('Legacy Contacts', [{ name: 'Old Field' }], {
      id: 'customer-intake'
    });
    const old = await service.createApp(existing.definition, existing.layout);
    const oldDefinition = await readFile(old.definitionPath, 'utf8');
    const oldLayout = await readFile(old.layoutPath, 'utf8');
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(definition.id).toBe('customer-intake-2');
    expect(definition.title).toBe('Customer Intake');
    expect(definition.layoutId).not.toBe(existing.definition.layoutId);
    expect(open.mock.calls[0]![3]).toMatchObject({ initiallyUnsaved: true });
    expect(await readFile(old.definitionPath, 'utf8')).toBe(oldDefinition);
    expect(await readFile(old.layoutPath, 'utf8')).toBe(oldLayout);
    await actions().save(definition);
    expect(await readFile(old.definitionPath, 'utf8')).toBe(oldDefinition);
    expect(await readFile(old.layoutPath, 'utf8')).toBe(oldLayout);
    expect((await service.load('customer-intake-2')).definition.title).toBe('Customer Intake');
  });

  it('reuses an existing saved app mapped to the same layout', async () => {
    const { deps, project, fmClient } = fixture();
    const service = new FmWebIntakeService(project);
    const existing = registrationAppFromFields('Customer Intake', [{ name: 'Saved Field' }], {
      id: 'customer-intake'
    });
    await service.createApp(existing.definition, existing.layout);
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, { profileId: 'profile', layoutName: 'Customer Intake' });
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(definition.id).toBe('customer-intake');
    expect(definition.fields.map((field) => field.fmFieldName)).toEqual(['Saved Field']);
    expect(open.mock.calls[0]![3]).toMatchObject({ initiallyUnsaved: false });
  });

  it('honors the selected connection when reopening a saved layout form from a second profile sharing the layout name', async () => {
    const { deps, project, fmClient } = fixture();
    const profileA = { id: 'profile-a', name: 'Dev Events', database: 'Events' };
    const profileB = { id: 'profile-b', name: 'Staging Events', database: 'EventsStaging' };
    deps.profileStore.listProfiles.mockResolvedValue([profileA, profileB]);
    deps.profileStore.getProfile.mockImplementation(async (id: string) =>
      id === profileA.id ? profileA : id === profileB.id ? profileB : undefined
    );

    // 1. Create and save the layout-derived form from connection A.
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, {
      profileId: 'profile-a',
      layoutName: 'Customer Intake'
    });
    const initial = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    await actions().save({ ...initial, title: 'Customer Intake (Customized)' });
    expect(project.setActiveProfile).toHaveBeenLastCalledWith('profile-a');
    expect(project.syncMetadata).toHaveBeenCalledTimes(1);
    expect(project.syncMetadata).toHaveBeenLastCalledWith(profileA);
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenCalledTimes(1);
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenLastCalledWith({
      profileId: 'profile-a',
      layout: 'Customer Intake',
      source: 'auto',
      metadata: directLayoutMetadata
    });

    // 2. Reopen on the same connection A: stays clean and does not resync on a label edit.
    open.mockClear();
    fmClient.getLayoutMetadata.mockResolvedValueOnce(directLayoutMetadata as never);
    await createFmWebApp(deps as never, {
      profileId: 'profile-a',
      layoutName: 'Customer Intake'
    });
    expect(open.mock.calls[0]![3]).toMatchObject({ initiallyUnsaved: false });
    expect(open.mock.calls[0]![3].connectionNotice).toBeUndefined();
    const sameProfileDef = open.mock.calls[0]![1] as typeof initial;
    await actions().save({ ...sameProfileDef, submitLabel: 'Send now' });
    expect(project.setActiveProfile).toHaveBeenCalledTimes(1);
    expect(project.syncMetadata).toHaveBeenCalledTimes(1);

    // 3. Reopen from connection B while active connection is still A: leaves A active until Save,
    // marks the editor unsaved with a connection notice, and binds/syncs B on Save.
    open.mockClear();
    const stagingMetadata = {
      ...directLayoutMetadata,
      fieldMetaData: [
        ...directLayoutMetadata.fieldMetaData,
        { name: 'Staging Extra', type: 'normal', result: 'text' }
      ]
    };
    fmClient.getLayoutMetadata.mockResolvedValueOnce(stagingMetadata as never);
    await createFmWebApp(deps as never, {
      profileId: 'profile-b',
      layoutName: 'Customer Intake'
    });
    expect(fmClient.getLayoutMetadata).toHaveBeenLastCalledWith(profileB, 'Customer Intake', {
      recordHistory: false
    });
    expect(deps.profileStore.getActiveProfileId()).toBe('profile-a');
    expect(project.setActiveProfile).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]![3]).toMatchObject({
      initiallyUnsaved: true,
      connectionNotice: expect.stringContaining('Staging Events')
    });

    const reopened = open.mock.calls[0]![1] as typeof initial;
    expect(reopened.title).toBe('Customer Intake (Customized)');
    await actions().save(reopened);
    expect(deps.profileStore.getActiveProfileId()).toBe('profile-b');
    expect(project.setActiveProfile).toHaveBeenCalledTimes(2);
    expect(project.setActiveProfile).toHaveBeenLastCalledWith('profile-b');
    expect(project.syncMetadata).toHaveBeenCalledTimes(2);
    expect(project.syncMetadata).toHaveBeenLastCalledWith(profileB);
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenCalledTimes(2);
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenLastCalledWith({
      profileId: 'profile-b',
      layout: 'Customer Intake',
      source: 'auto',
      metadata: stagingMetadata
    });

    // A second save in the same editor session does not resync or recapture.
    await actions().save({ ...reopened, submitLabel: 'Submit to Staging' });
    expect(project.setActiveProfile).toHaveBeenCalledTimes(2);
    expect(project.syncMetadata).toHaveBeenCalledTimes(2);
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenCalledTimes(2);
  });

  it('explains incompatible fields and avoids writing a false snapshot when reopening a saved layout form on a different connection schema', async () => {
    const { deps, project, fmClient } = fixture();
    const profileA = { id: 'profile-a', name: 'Solution A', database: 'Events' };
    const profileB = { id: 'profile-b', name: 'Solution B', database: 'Inventory' };
    deps.profileStore.listProfiles.mockResolvedValue([profileA, profileB]);
    deps.profileStore.getProfile.mockImplementation(async (id: string) =>
      id === profileA.id ? profileA : id === profileB.id ? profileB : undefined
    );

    fmClient.getLayoutMetadata.mockResolvedValueOnce({
      fieldMetaData: [{ name: 'Attendee Name', type: 'normal', result: 'text' }]
    } as never);
    await createFmWebApp(deps as never, { profileId: 'profile-a', layoutName: 'Shared Layout' });
    const created = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    await actions().save(created);
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenCalledTimes(1);

    open.mockClear();
    fmClient.getLayoutMetadata.mockResolvedValueOnce({
      fieldMetaData: [{ name: 'Part Number', type: 'normal', result: 'text' }]
    } as never);
    await createFmWebApp(deps as never, { profileId: 'profile-b', layoutName: 'Shared Layout' });
    expect(open.mock.calls[0]![3]).toMatchObject({
      initiallyUnsaved: true,
      connectionNotice: expect.stringContaining('Attendee Name')
    });
    expect(open.mock.calls[0]![3].connectionNotice).toContain('Solution B');

    await actions().save(open.mock.calls[0]![1] as typeof created);
    expect(project.setActiveProfile).toHaveBeenLastCalledWith('profile-b');
    expect(project.syncMetadata).toHaveBeenLastCalledWith(profileB);
    // Incompatible saved mapping does not record a misleading baseline snapshot for profile-b.
    expect(deps.snapshotStore.captureSnapshot).toHaveBeenCalledTimes(1);
  });

  it('goes back to the invented data when the source changes to the sample fields', async () => {
    const { deps } = fixture();
    // The app was built with the FileMaker fields, and saved.
    pickFileMaker();
    await createFmWebApp(deps as never);
    const fromFileMaker = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    await actions().save(fromFileMaker);
    const savedBefore = await readFile(
      path.join(root, '.fmweb/intakes/event-registration.intake.json'),
      'utf8'
    );
    open.mockClear();
    // The developer asks for the invented data again.
    await createFmWebApp(deps as never, {
      source: 'sample',
      changeSource: true,
      starter: 'event-registration'
    });
    const back = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    const sample = eventRegistrationExample();
    expect(back.fields.map((field) => field.fmFieldName)).toEqual(
      sample.definition.fields.map((field) => field.fmFieldName)
    );
    expect(back.layoutId).toBe(sample.layout.id);
    // The saved app still holds the FileMaker layout until the developer saves.
    expect(
      await readFile(path.join(root, '.fmweb/intakes/event-registration.intake.json'), 'utf8')
    ).toBe(savedBefore);
    // The editor's way back asks for the sample source by name.
    await actions().changeSource?.('sample');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.createFmWebApp',
      expect.objectContaining({ source: 'sample', changeSource: true })
    );
  });

  it('refuses a starter identifier the wizard does not offer', async () => {
    const { deps } = fixture();
    await expect(createFmWebApp(deps as never, { starter: 'not-a-starter' })).rejects.toThrow(
      'starter'
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('offers both starters and uses the chosen starter for the sample app, its file and its preview route', async () => {
    const { deps, project } = fixture();
    pickSequence(['Feedback or Request Form', 'Try sample fields']);
    await createFmWebApp(deps as never);
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof feedbackRequestExample
    >['definition'];
    expect(definition.id).toBe('feedback-request');
    expect(definition.title).toBe('Feedback or request form');
    expect(definition.fields.map((field) => field.fmFieldName)).toEqual([
      ' Full Name ',
      'Email Address',
      'Topic',
      'Message'
    ]);
    await actions().save(definition);
    await expect(
      readFile(path.join(root, '.fmweb/intakes/feedback-request.intake.json'), 'utf8')
    ).resolves.toContain('feedback-request');
    await actions().run('preview');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.startFmWebPreviewServer',
      { intakeId: 'feedback-request' }
    );
    expect(project.ensureProjectInitialized).toHaveBeenCalled();
  });

  it('cancelling the starter step opens no editor and writes no app files', async () => {
    const { deps, project } = fixture();
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);
    await createFmWebApp(deps as never);
    expect(open).not.toHaveBeenCalled();
    expect(project.ensureProjectInitialized).not.toHaveBeenCalled();
  });

  it('cancels the prompt without selecting fields, saving files or opening an editor', async () => {
    const { deps, project } = fixture();
    pickFileMaker();
    vi.mocked(vscode.window.showInputBox).mockResolvedValue(undefined);
    await createFmWebApp(deps as never, { source: 'draft' });
    expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(3);
    expect(open).not.toHaveBeenCalled();
    expect(project.ensureProjectInitialized).not.toHaveBeenCalled();
  });

  it('resumes prompt drafting after creating the first connection', async () => {
    const { deps } = fixture();
    deps.profileStore.listProfiles.mockResolvedValue([]);
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Add Connection' as never);
    pickSequence(['Event Registration', 'Use FileMaker fields']);
    await createFmWebApp(deps as never, { source: 'draft' });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.addConnectionProfile',
      { continueToFmWebApp: true, draft: true, starter: 'event-registration' }
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps a layout-derived app identity when continuing to Add Connection', async () => {
    const { deps } = fixture();
    deps.profileStore.listProfiles.mockResolvedValue([]);
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Add Connection' as never);
    await createFmWebApp(deps as never, {
      source: 'filemaker',
      changeSource: true,
      appId: 'customer-intake',
      title: 'Customer Intake'
    });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.addConnectionProfile',
      {
        continueToFmWebApp: true,
        appId: 'customer-intake',
        title: 'Customer Intake'
      }
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps the chosen starter when it hands over to the connection wizard', async () => {
    const { deps } = fixture();
    deps.profileStore.listProfiles.mockResolvedValue([]);
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Add Connection' as never);
    pickSequence(['Feedback or Request Form', 'Use FileMaker fields']);
    await createFmWebApp(deps as never);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.addConnectionProfile',
      { continueToFmWebApp: true, starter: 'feedback-request' }
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('chooses exact FileMaker layout/fields, excludes readonly fields, and saves before preview', async () => {
    const { deps, project, fmClient } = fixture();
    pickFileMaker();
    await createFmWebApp(deps as never);
    expect(fmClient.getLayoutMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'profile' }),
      ' Registrations ',
      { recordHistory: false }
    );
    const model = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    expect(model.fields.map((field) => field.fmFieldName)).toEqual([' Full Name ', 'Email']);
    expect(project.ensureProjectInitialized).not.toHaveBeenCalled();
    await actions().save({ ...model, title: 'Registration day' });
    await actions().run('preview');
    expect(project.setActiveProfile).toHaveBeenCalledWith('profile');
    expect(project.syncMetadata).toHaveBeenCalledOnce();
    const saved = JSON.parse(
      await readFile(path.join(root, '.fmweb/intakes/event-registration.intake.json'), 'utf8')
    );
    expect(saved.title).toBe('Registration day');
    expect(saved.fields[0].fmFieldName).toBe(' Full Name ');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.startFmWebPreviewServer',
      { intakeId: 'event-registration' }
    );
    await actions().run('filemaker');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.startFmWebPreviewServer',
      { intakeId: 'event-registration', registrationMode: 'filemaker' }
    );
    await actions().save({ ...model, title: 'Updated day' });
    expect(project.syncMetadata).toHaveBeenCalledOnce();
  });
  it('continues through connection creation when no profiles exist', async () => {
    const { deps } = fixture();
    deps.profileStore.listProfiles.mockResolvedValue([]);
    pickFileMaker();
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Add Connection' as never);
    await createFmWebApp(deps as never);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'filemakerDataApiTools.addConnectionProfile',
      { continueToFmWebApp: true, starter: 'event-registration' }
    );
    expect(open).not.toHaveBeenCalled();
  });
  it('changes a sample app to FileMaker fields on Save and preserves the original source', async () => {
    const { deps, project } = fixture();
    const sample = eventRegistrationExample();
    const service = new FmWebIntakeService(project);
    const old = await service.createApp(sample.definition, sample.layout);
    const bytes = await readFile(old.layoutPath, 'utf8');
    pickFileMaker();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Open draft' as never);
    await createFmWebApp(deps as never, { source: 'filemaker', changeSource: true });
    expect((await service.load('event-registration')).revision).toBe(old.revision);
    const definition = open.mock.calls[0]![1] as typeof sample.definition;
    expect(definition.title).toBe(sample.definition.title);
    expect(definition.fields.map((field) => field.fmFieldName)).toEqual([' Full Name ', 'Email']);
    await actions().save(definition);
    const updated = await service.load('event-registration');
    expect(updated.layout.fmLayoutName).toBe(' Registrations ');
    expect(updated.layout.id).not.toBe(old.layout.id);
    expect(await readFile(old.layoutPath, 'utf8')).toBe(bytes);
    await actions().save({ ...definition, title: 'Next edit' });
    expect((await service.load('event-registration')).definition.title).toBe('Next edit');
  });
  it('changes a sample app in steps to FileMaker fields and opens a form that saves as it is', async () => {
    const { deps, project } = fixture();
    const sample = membershipSignupExample();
    const service = new FmWebIntakeService(project);
    await service.createApp(sample.definition, sample.layout);
    pickFileMaker();
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Open draft' as never);
    await createFmWebApp(deps as never, {
      source: 'filemaker',
      changeSource: true,
      starter: 'membership-signup'
    });
    const definition = open.mock.calls[0]![1] as typeof sample.definition;
    // The new fields name no step, so they start on the first one and the empty second step goes.
    expect(definition.pages?.map((page) => page.id)).toEqual(['about']);
    expect(definition.fields.map((field) => field.pageId)).toEqual(['about', 'about']);
    expect(intakeDefinitionSchema.safeParse(definition).success).toBe(true);
    await actions().save(definition);
    expect((await service.load('membership-signup')).definition.pages).toHaveLength(1);
  });
  it('blocks switching a mismatched source and tells the user how to repair it', async () => {
    const { deps, project, fmClient } = fixture();
    const sample = eventRegistrationExample();
    const service = new FmWebIntakeService(project);
    const saved = await service.createApp(sample.definition, sample.layout);
    const mismatchedSource = JSON.stringify({
      ...sample.layout,
      id: membershipSignupExample().layout.id
    });
    await writeFile(saved.layoutPath, mismatchedSource);
    const originalDefinition = await readFile(saved.definitionPath, 'utf8');
    await expect(
      createFmWebApp(deps as never, { source: 'filemaker', changeSource: true })
    ).rejects.toThrow(
      `choose Open source layout. Set the layout JSON's "id" to "${sample.layout.id}"`
    );
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(fmClient.listLayouts).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(await readFile(saved.layoutPath, 'utf8')).toBe(mismatchedSource);
    expect(await readFile(saved.definitionPath, 'utf8')).toBe(originalDefinition);
  });
  it('does not treat a saved FileMaker form with the sample layout name as a sample', async () => {
    const { deps } = fixture();
    pickFileMaker();
    await createFmWebApp(deps as never);
    const definition = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    const postSubmitScript = { name: ' After registration ' };
    await actions().save({ ...definition, postSubmitScript });
    open.mockClear();

    await createFmWebApp(deps as never, { source: 'filemaker', changeSource: true });

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(open.mock.calls[0]![1]).toMatchObject({ postSubmitScript });
  });
  it('treats an identically named container as a new upload and saves it', async () => {
    const { deps, project, fmClient } = fixture();
    const sample = eventRegistrationExample();
    const service = new FmWebIntakeService(project);
    await service.createApp(sample.definition, sample.layout);
    fmClient.getLayoutMetadata.mockResolvedValueOnce({
      fieldMetaData: [
        { name: ' Full Name ', type: 'normal', result: 'text' },
        { name: 'Session', type: 'normal', result: 'container' }
      ]
    });
    pickFileMaker();
    const warning = vi
      .mocked(vscode.window.showWarningMessage)
      .mockResolvedValueOnce('Open draft' as never);
    await createFmWebApp(deps as never, { source: 'filemaker', changeSource: true });
    expect((warning.mock.calls[0]![1] as vscode.MessageOptions).detail).toContain(
      'New fields — "Session"'
    );
    const definition = open.mock.calls[0]![1] as typeof sample.definition;
    await actions().save(definition);
    expect((await service.load('event-registration')).definition.fields[1]?.kind).toBe('file');
  });
  it.each(intakeStarters)(
    'reviews $id and leaves the saved sample untouched on dismissal',
    async (starter) => {
      const { deps, project } = fixture();
      const sample = starter.example();
      const service = new FmWebIntakeService(project);
      const saved = await service.createApp(sample.definition, sample.layout);
      const files = [
        saved.layoutPath,
        path.join(root, '.fmweb/intakes', starter.id + '.intake.json')
      ];
      const bytes = () => Promise.all(files.map((file) => readFile(file)));
      const before = await bytes();
      pickFileMaker();
      vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);
      await createFmWebApp(deps as never, {
        source: 'filemaker',
        changeSource: true,
        starter: starter.id
      });
      const warning = vi.mocked(vscode.window.showWarningMessage);
      expect(warning).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ modal: true }),
        'Open draft'
      );
      const { detail } = warning.mock.calls[0]![1] as vscode.MessageOptions;
      expect(detail).toContain('Removed inputs');
      expect(detail).toContain('New fields');
      if (starter.id === 'event-registration') {
        expect(detail).toContain('Retained fields — " Full Name "');
        expect(detail).toContain('Removed choices — "Session"');
      }
      if (starter.id === 'membership-signup')
        expect(detail).toContain('Removed steps — "Step 2 — Your membership"');
      if (starter.id === 'support-ticket')
        expect(detail).toContain('Removed conditions — "Order Number"');
      expect(open).not.toHaveBeenCalled();
      expect(project.setActiveProfile).not.toHaveBeenCalled();
      expect(project.syncMetadata).not.toHaveBeenCalled();
      expect(await bytes()).toEqual(before);
    }
  );
  it('turns sample sharing and follow-ups off in a prompt-selected draft and after saving', async () => {
    const { deps, project } = fixture();
    const sample = intakeStarters.find((item) => item.id === 'suggestion-box')!.example();
    const service = new FmWebIntakeService(project);
    sample.definition.confirmation = { addressFieldId: 'email', subject: 'Thanks', body: 'Thanks' };
    sample.definition.postSubmitScript = { name: 'After suggestion' };
    await service.createApp(sample.definition, sample.layout);
    pickFileMaker();
    vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(
      'Draft a form titled "Ideas". Require email.'
    );
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Open draft' as never);
    await createFmWebApp(deps as never, {
      source: 'draft',
      changeSource: true,
      starter: 'suggestion-box'
    });
    const definition = open.mock.calls[0]![1] as typeof sample.definition;
    const review = vi.mocked(vscode.window.showWarningMessage).mock
      .calls[0]![1] as vscode.MessageOptions;
    expect(review.detail).toContain('New title — "Ideas"');
    expect(review.detail).toContain('Record list turned off.');
    expect(review.detail).toContain('Record detail page turned off.');
    expect(review.detail).toContain('Confirmation email turned off.');
    expect(review.detail).toContain('After-submit script turned off.');
    expect(definition.views).toBeUndefined();
    expect(definition.confirmation).toBeUndefined();
    expect(definition.postSubmitScript).toBeUndefined();
    expect((await service.load('suggestion-box')).definition.views?.list?.access).toBe('public');
    await actions().save(definition);
    const saved = (await service.load('suggestion-box')).definition;
    expect(saved.views).toBeUndefined();
    expect(saved.confirmation).toBeUndefined();
    expect(saved.postSubmitScript).toBeUndefined();
  });
  it('cancels a source change without modifying the saved sample', async () => {
    const { deps, project } = fixture();
    const sample = eventRegistrationExample();
    const service = new FmWebIntakeService(project);
    const old = await service.createApp(sample.definition, sample.layout);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);
    await createFmWebApp(deps as never, { source: 'filemaker', changeSource: true });
    expect(open).not.toHaveBeenCalled();
    expect((await service.load('event-registration')).revision).toBe(old.revision);
  });
  it('resumes a saved app without repeating setup or reading the server', async () => {
    const { deps, project, fmClient } = fixture();
    const app = eventRegistrationExample();
    await new FmWebIntakeService(project).createApp(app.definition, app.layout);
    pickSequence(['Event Registration']);
    await createFmWebApp(deps as never);
    expect(fmClient.listLayouts).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(1);
    await actions().save({ ...app.definition, title: 'Resumed app' });
    expect(
      (await new FmWebIntakeService(project).load('event-registration')).definition.title
    ).toBe('Resumed app');
  });
  it.each([0, 1, 2, 3, 4])(
    'cancels at setup stage %s without creating app files',
    async (cancelAt) => {
      const { deps, project } = fixture();
      let step = 0;
      vi.mocked(vscode.window.showQuickPick).mockImplementation(async (items, options) => {
        if (step++ === cancelAt) return undefined;
        const choices = items as unknown as Array<Record<string, unknown>>;
        if (options?.canPickMany) return choices as never;
        // The steps are the starter, the data source, the connection, the layout and the fields.
        if (options?.title === 'Create FM Web App · Data')
          return (choices.find((item) => item.value === 'filemaker') ?? choices[0]) as never;
        return choices[0] as never;
      });
      await createFmWebApp(deps as never);
      expect(open).not.toHaveBeenCalled();
      expect(project.ensureProjectInitialized).not.toHaveBeenCalled();
    }
  );
  it('supports sample fields and refuses changed-workspace saves', async () => {
    const { deps } = fixture();
    pickSequence(['Event Registration', 'Try sample fields']);
    await createFmWebApp(deps as never);
    const model = open.mock.calls[0]![1] as ReturnType<
      typeof eventRegistrationExample
    >['definition'];
    const previous = root;
    root += '-changed';
    await expect(actions().save(model)).rejects.toThrow('workspace changed');
    root = previous;
  });
  it('refuses trust and does not replace a malformed existing app', async () => {
    const { deps, project } = fixture();
    (vscode.workspace as { isTrusted: boolean }).isTrusted = false;
    await expect(createFmWebApp(deps as never)).rejects.toThrow('Trust');
    (vscode.workspace as { isTrusted: boolean }).isTrusted = true;
    await mkdir(path.join(root, '.fmweb/intakes'), { recursive: true });
    const { writeFile } = await import('fs/promises');
    await writeFile(path.join(root, '.fmweb/intakes/event-registration.intake.json'), '{bad');
    await expect(createFmWebApp(deps as never)).rejects.toThrow();
    expect(project.setActiveProfile).not.toHaveBeenCalled();
  });
  it('remembers the wizard while a folder is opened so it can resume after the window reloads', async () => {
    const { deps, context, project } = fixture();
    project.getWorkspaceRoot = () => undefined;
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Open Folder' as never);
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([{ fsPath: '/tmp/app' }] as never);
    await createFmWebApp(deps as never);
    expect(context.globalState.update).toHaveBeenCalledWith(PENDING_FIRST_RUN_KEY, true);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('vscode.openFolder', {
      fsPath: '/tmp/app'
    });
    expect(open).not.toHaveBeenCalled();
  });
});
