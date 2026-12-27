import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { intakeStarters, starterById, type IntakeStarter } from '@fmweb/shared';

import { versionFooterHtml } from '../../about/runtimeVersion';
import { designerLayoutMetadata, type DesignerFieldMetadata } from '../../fmweb/fieldMetadata';
import { containerAppFields, writableAppFields } from '../../services/fmWebAppModel';
import {
  matchTemplate,
  missingRequiredFields,
  unfillableRequiredFields
} from '../../services/fmWebTemplateMatch';
import type { Logger } from '../../services/logger';
import type { ConnectionProfile } from '../../types/fm';
import { credentialBinding } from '../../utils/credentialBinding';
import { toUserErrorMessage } from '../../utils/errorUx';
import { buildWebviewCsp, createNonce } from '../common/csp';
import { getStringField, toRecord } from '../common/messageValidation';

export interface TemplateGalleryDeps {
  listProfiles: () => Promise<ConnectionProfile[]>;
  listLayouts: (profile: ConnectionProfile) => Promise<string[]>;
  readLayout: (profile: ConnectionProfile, layout: string) => Promise<Record<string, unknown>>;
  /** Whether this project already has a form made from the template. */
  isSaved: (starterId: string) => Promise<boolean>;
  logger: Pick<Logger, 'warn'>;
}

/** What a template offers, in the words the card shows. */
export function templateFeatures(starter: IntakeStarter): string[] {
  const { fields, pages, views, staffDashboard, staffTimeline } = starter.example().definition;
  return [
    `${fields.length} questions`,
    ...(pages && pages.length > 1 ? [`${pages.length} steps`] : []),
    ...(views?.list?.access === 'public' ? ['Public list'] : []),
    ...(views?.customerEmailFieldId ? ['Customer sign-in'] : []),
    'Staff area',
    ...(staffDashboard ? ['Dashboard'] : []),
    ...(staffTimeline ? ['Timeline'] : [])
  ];
}

/** Pick a template, then line its questions up with the fields of a FileMaker layout. */
export class TemplateGalleryPanel {
  private static current: TemplateGalleryPanel | undefined;

  private profileId?: string;
  /** Where that connection pointed when its layouts were read. */
  private target?: string;
  /** Only the newest request may fill the page: a slow server can answer an older one last. */
  private request = 0;
  private read?: { layout: string; fields: DesignerFieldMetadata[] };

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    private deps: TemplateGalleryDeps,
    private preferredProfileId?: string
  ) {
    panel.webview.html = renderTemplateGallery(panel.webview, context);
    panel.onDidDispose(() => {
      if (TemplateGalleryPanel.current === this) TemplateGalleryPanel.current = undefined;
    });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.receive(message);
    });
  }

  public static show(
    context: vscode.ExtensionContext,
    deps: TemplateGalleryDeps,
    /** A connection the user asked for: it replaces the one shown. */
    profileId?: string,
    /** Shown first when nothing was asked for, such as the active connection. */
    startWith?: string
  ): void {
    const current = TemplateGalleryPanel.current;
    if (current) {
      current.deps = deps;
      // Only where the page starts: a connection already picked on it stays.
      current.preferredProfileId = profileId ?? startWith ?? current.preferredProfileId;
      current.panel.reveal(vscode.ViewColumn.One);
      void current.receive({ type: 'ready', select: profileId });
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'filemakerTemplateGallery',
      'Choose a Template',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(context.extensionUri, 'dist', 'webviews', 'templateGallery', 'ui')
        ]
      }
    );
    TemplateGalleryPanel.current = new TemplateGalleryPanel(
      panel,
      context,
      deps,
      profileId ?? startWith
    );
  }

  private async receive(raw: unknown): Promise<void> {
    const message = toRecord(raw);
    if (!message) return;
    const type = getStringField(message, 'type');
    const starter = starterById(getStringField(message, 'template') ?? '');
    // Reading layouts or fields takes the next number; a later choice makes this one out of date.
    const reading = type === 'layouts' || type === 'match' ? this.request + 1 : undefined;
    try {
      switch (type) {
        case 'ready':
          await this.sendTemplates(getStringField(message, 'select'));
          break;
        case 'connect':
          await vscode.commands.executeCommand('filemakerDataApiTools.addConnectionProfile');
          break;
        case 'layouts':
          await this.sendLayouts(getStringField(message, 'profileId') ?? '');
          break;
        case 'match':
          if (starter) await this.sendMatches(starter, rawName(message.layout));
          break;
        case 'sample':
        case 'open':
          if (starter) {
            await vscode.commands.executeCommand('filemakerDataApiTools.createFmWebApp', {
              starter: starter.id,
              source: 'sample'
            });
          }
          break;
        case 'create':
          if (starter) {
            await this.create(
              starter,
              rawName(message.layout),
              message.matches,
              message.publicRecords === true
            );
          }
          break;
      }
    } catch (error) {
      this.deps.logger.warn('The template page could not finish a step.', {
        step: type,
        error: error instanceof Error ? error.message : String(error)
      });
      if (reading !== undefined && reading !== this.request) return;
      await this.panel.webview.postMessage({
        type: 'problem',
        text: toUserErrorMessage(error, 'That did not work. Try again.')
      });
    }
  }

  /** `select` is a connection the user just asked for elsewhere, so it replaces the one shown. */
  private async sendTemplates(select?: string): Promise<void> {
    const profiles = await this.deps.listProfiles();
    const saved = await Promise.all(intakeStarters.map(({ id }) => this.deps.isSaved(id)));
    await this.panel.webview.postMessage({
      type: 'templates',
      templates: intakeStarters.map((starter, index) => {
        const { branding, fields, submitLabel } = starter.example().definition;
        return {
          id: starter.id,
          label: starter.label,
          description: starter.description,
          accent: branding!.accentColor,
          button: starter.copy.submitLabel || submitLabel,
          questions: fields.slice(0, 3).map((field) => field.label),
          features: templateFeatures(starter),
          saved: saved[index]
        };
      }),
      connections: profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        database: profile.database,
        // Changes when the connection is pointed somewhere else, so its layouts are read again.
        target: targetOf(profile)
      })),
      profileId: this.preferredProfileId,
      select
    });
  }

  private async profile(id: string | undefined): Promise<ConnectionProfile> {
    const profile = (await this.deps.listProfiles()).find((item) => item.id === id);
    if (!profile) throw new Error('That FileMaker connection no longer exists. Choose another.');
    return profile;
  }

  /** The chosen connection, as long as it still opens the file whose layouts are on the page. */
  private async sameProfile(): Promise<ConnectionProfile> {
    const profile = await this.profile(this.profileId);
    if (targetOf(profile) !== this.target) {
      throw new Error(
        'This FileMaker connection was changed. Choose it again to read its layouts and check the matches.'
      );
    }
    return profile;
  }

  private async sendLayouts(profileId: string): Promise<void> {
    const request = ++this.request;
    this.read = undefined;
    this.profileId = profileId;
    const profile = await this.profile(profileId);
    this.target = targetOf(profile);
    const layouts = await this.deps.listLayouts(profile);
    if (request !== this.request) return;
    await this.panel.webview.postMessage({ type: 'layouts', profileId, layouts });
  }

  private async sendMatches(starter: IntakeStarter, layout: string): Promise<void> {
    const request = ++this.request;
    const metadata = await this.deps.readLayout(await this.sameProfile(), layout);
    if (request !== this.request) return;
    const { fields } = designerLayoutMetadata(layout, metadata);
    const writable = writableAppFields(fields);
    if (!writable.length) {
      throw new Error(
        `The layout "${layout}" has no fields a form can fill in. Choose a layout with editable fields.`
      );
    }
    this.read = { layout, fields };
    await this.panel.webview.postMessage({
      type: 'matches',
      template: starter.id,
      layout,
      customerEmail: starter.example().definition.views?.customerEmailFieldId,
      questions: matchTemplate(starter, fields),
      fields: writable.map((field) => ({ name: field.name, type: field.type ?? 'text' })),
      containers: containerAppFields(fields).map((field) => ({
        name: field.name,
        type: 'container'
      })),
      required: missingRequiredFields(fields, {}),
      blocked: unfillableRequiredFields(fields)
    });
  }

  private async create(
    starter: IntakeStarter,
    layout: string,
    raw: unknown,
    publicRecords: boolean
  ): Promise<void> {
    // The answers belong to the layout they were checked against. Another one can finish loading
    // while the connection is looked up, so what was read is kept from here on.
    const { read, profileId } = this;
    if (!read) throw new Error('Choose a layout first.');
    if (read.layout !== layout) {
      throw new Error('The layout changed. Check the matches again, then create the form.');
    }
    await this.sameProfile();
    const names = new Set(
      [...writableAppFields(read.fields), ...containerAppFields(read.fields)].map(
        (field) => field.name
      )
    );
    const answers = toRecord(raw) ?? {};
    const matches: Record<string, string> = {};
    for (const { id } of matchTemplate(starter, read.fields)) {
      // Field names are compared as FileMaker spells them, with every space kept.
      const name = Object.hasOwn(answers, id) ? answers[id] : undefined;
      if (typeof name === 'string' && names.has(name)) matches[id] = name;
    }
    await vscode.commands.executeCommand('filemakerDataApiTools.createFmWebApp', {
      starter: starter.id,
      profileId,
      layoutName: read.layout,
      matches,
      publicRecords
    });
  }
}

/** Stands for the server, file and account of a connection without naming them to the page. */
function targetOf(profile: ConnectionProfile): string {
  return createHash('sha256').update(credentialBinding(profile)).digest('hex').slice(0, 16);
}

/** A layout name exactly as FileMaker spells it. */
function rawName(value: unknown): string {
  return typeof value === 'string' && value.length <= 1000 ? value : '';
}

export function renderTemplateGallery(
  webview: vscode.Webview,
  context: vscode.ExtensionContext
): string {
  const nonce = createNonce();
  const asset = (name: string) =>
    webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'dist', 'webviews', 'templateGallery', 'ui', name)
    );
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${buildWebviewCsp(webview, { nonce })}" />
  <link rel="stylesheet" href="${asset('fieldStandards.css')}" />
  <link rel="stylesheet" href="${asset('styles.css')}" />
  <title>Choose a Template</title>
</head>
<body>
  <main class="gallery">
    <section id="choose" aria-labelledby="chooseTitle">
      <h1 id="chooseTitle" tabindex="-1">Choose a template</h1>
      <p class="subtitle">Each one gives you a page for visitors and a private area for your staff. You can change everything later.</p>
      <div id="cards" class="cards"></div>
    </section>

    <section id="setup" class="setup hidden" aria-labelledby="setupTitle">
      <button type="button" id="backBtn" class="secondary">Back to all templates</button>
      <h1 id="setupTitle" tabindex="-1"></h1>
      <p id="setupText" class="subtitle"></p>

      <div id="savedNote" class="note hidden">
        <p>You already have a form made from this template.</p>
        <button type="button" id="openBtn" class="primary">Open my saved form</button>
      </div>

      <div id="noConnection" class="note hidden">
        <p>Connect to FileMaker to use your own fields, or look around with sample data first.</p>
        <button type="button" id="connectBtn" class="primary">Connect to FileMaker</button>
      </div>

      <div id="mapping">
        <h2>Use my FileMaker fields</h2>
        <div class="field">
          <label for="connection">FileMaker file</label>
          <select id="connection"></select>
        </div>
        <div class="field">
          <label for="layout">Layout with the fields</label>
          <select id="layout" disabled></select>
          <span class="hint">Records are saved through this layout.</span>
          <button type="button" id="retryLayouts" class="secondary hidden">Read the layouts again</button>
        </div>
      </div>

      <form id="matchForm" class="hidden">
        <h2>Check the matches</h2>
        <p id="matchText"></p>
        <div id="questions" class="questions"></div>
        <p id="requiredText" class="hint"></p>
        <div id="publicRow" class="note hidden">
          <label><input type="checkbox" id="publicRecords" aria-describedby="publicText" /> Let visitors see the records on this layout</label>
          <p id="publicText" class="hint"></p>
        </div>
        <p id="customerRow" class="note hidden"></p>
        <button type="submit" id="createBtn" class="primary">Create my form</button>
      </form>

      <p id="status" class="status" role="status" aria-live="polite"></p>

      <div id="sampleRow" class="sample">
        <span>Just looking?</span>
        <button type="button" id="sampleBtn" class="secondary">Try it with sample data</button>
      </div>
    </section>
  </main>
  ${versionFooterHtml()}
  <script nonce="${nonce}" src="${asset('index.js')}"></script>
</body>
</html>`;
}
