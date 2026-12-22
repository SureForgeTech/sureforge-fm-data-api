import * as vscode from 'vscode';

import { designerLayoutMetadata } from '../../fmweb/fieldMetadata';
import { extractValueLists } from '../../utils/valueListParser';
import { buildWebviewCsp, createNonce } from '../common/csp';
import { getOptionalNumberField, getStringField, toRecord } from '../common/messageValidation';
import type { FMClient } from '../../services/fmClient';
import type { Logger } from '../../services/logger';
import type { ProfileStore } from '../../services/profileStore';

/** The everyday sections one layout workspace holds. */
export type LayoutWorkspaceTab = 'fields' | 'browse' | 'find' | 'scripts';

export interface LayoutWorkspaceOptions {
  profileId: string;
  layout: string;
  /** The section to show first. The existing commands open the matching one. */
  tab?: LayoutWorkspaceTab;
  /** Keep focus where it is (the explorer opens the workspace on selection). */
  preserveFocus?: boolean;
}

const TABS: LayoutWorkspaceTab[] = ['fields', 'browse', 'find', 'scripts'];
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

interface WorkspaceTarget {
  profileId: string;
  layout: string;
  tab: LayoutWorkspaceTab;
  limit: number;
  offset: number;
}

interface LayoutFields {
  fields: Array<{
    name: string;
    type?: string;
    kind?: string;
    global: boolean;
    options: string[];
  }>;
  portals: Array<{ name: string; fields: string[] }>;
  valueLists: Array<{ name: string; values: string[] }>;
}

function normalize(options: LayoutWorkspaceOptions): WorkspaceTarget {
  return {
    profileId: options.profileId,
    layout: options.layout,
    tab: options.tab && TABS.includes(options.tab) ? options.tab : 'fields',
    limit: DEFAULT_LIMIT,
    offset: 1
  };
}

/**
 * One panel for one FileMaker connection and layout: its fields, its records, and the way on to
 * the find and script surfaces. The connection and layout are held here, so the page never names
 * another profile or layout and no request from it can reach one.
 */
export class LayoutWorkspacePanel {
  private static current: LayoutWorkspacePanel | undefined;

  private target: WorkspaceTarget;
  /** Bumped on every layout switch and every init, so an older read cannot post over a newer one. */
  private revision = 0;
  /** Layout metadata read once per connection and layout; a failed read is not kept. */
  private readonly metadata = new Map<string, Promise<LayoutFields>>();
  private disposed = false;
  private browsing = false;

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    private readonly profileStore: ProfileStore,
    private readonly fmClient: FMClient,
    private readonly logger: Pick<Logger, 'warn'>,
    target: WorkspaceTarget
  ) {
    this.target = target;
    this.panel.webview.html = renderLayoutWorkspace(this.panel.webview, context);
    this.panel.onDidDispose(() => {
      this.disposed = true;
      LayoutWorkspacePanel.current = undefined;
    });
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.receive(message);
    });
  }

  public static createOrShow(
    context: vscode.ExtensionContext,
    profileStore: ProfileStore,
    fmClient: FMClient,
    logger: Pick<Logger, 'warn'>,
    options: LayoutWorkspaceOptions
  ): void {
    const current = LayoutWorkspacePanel.current;
    if (current && !current.disposed) {
      // A layout switch keeps the connection and the layout paired: both come from the caller.
      current.target = {
        ...normalize(options),
        tab: options.tab ?? current.target.tab
      };
      current.revision += 1;
      current.panel.reveal(vscode.ViewColumn.One, options.preserveFocus);
      void current.sendInit();
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'filemakerLayoutWorkspace',
      'FileMaker Layout Workspace',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(context.extensionUri, 'dist', 'webviews', 'layoutWorkspace', 'ui')
        ]
      }
    );
    LayoutWorkspacePanel.current = new LayoutWorkspacePanel(
      panel,
      context,
      profileStore,
      fmClient,
      logger,
      normalize(options)
    );
  }

  private async receive(raw: unknown): Promise<void> {
    const value = toRecord(raw);
    const type = value ? getStringField(value, 'type') : undefined;
    if (!value || !type) return;
    try {
      switch (type) {
        case 'ready':
          await this.sendInit();
          break;
        case 'browse':
          await this.browse(
            getOptionalNumberField(value, 'offset'),
            getOptionalNumberField(value, 'limit')
          );
          break;
        case 'openFind':
          await vscode.commands.executeCommand('filemakerDataApiTools.openQueryBuilder', {
            profileId: this.target.profileId,
            layout: this.target.layout
          });
          break;
        case 'openScripts':
          await vscode.commands.executeCommand('filemakerDataApiTools.openScriptRunner', {
            profileId: this.target.profileId,
            layout: this.target.layout
          });
          break;
        default:
          break;
      }
    } catch (error) {
      this.logger.warn('Layout workspace request failed.', { type, error });
      await this.post({
        type: 'error',
        message: error instanceof Error ? error.message : 'The layout workspace request failed.'
      });
    }
  }

  private async sendInit(): Promise<void> {
    const target = this.target;
    const revision = ++this.revision;
    const stale = () => revision !== this.revision;
    const { profileId, layout, tab, limit, offset } = target;
    const profile = await this.profileStore.getProfile(profileId);
    if (stale()) return;
    if (!profile) {
      await this.post({
        type: 'error',
        message: 'That FileMaker connection no longer exists. Refresh the Connections view.'
      });
      return;
    }
    await this.post({
      type: 'init',
      payload: { profileName: profile.name, database: profile.database, layout, tab, limit, offset }
    });
    try {
      const fields = await this.fieldsFor();
      if (stale()) return;
      await this.post({ type: 'fields', payload: fields });
    } catch (error) {
      if (stale()) return;
      this.logger.warn('Failed to read layout metadata for the layout workspace.', {
        profileId,
        layout,
        error
      });
      await this.post({
        type: 'fieldsError',
        message: error instanceof Error ? error.message : 'The layout metadata could not be read.'
      });
    }
  }

  private fieldsFor(): Promise<LayoutFields> {
    const target = this.target;
    const key = `${target.profileId}\n${target.layout}`;
    let loaded = this.metadata.get(key);
    if (!loaded) {
      loaded = this.loadFields(target.profileId, target.layout);
      this.metadata.set(key, loaded);
      loaded.catch(() => this.metadata.delete(key));
    }
    return loaded;
  }

  private async loadFields(profileId: string, layout: string): Promise<LayoutFields> {
    const profile = await this.profileStore.getProfile(profileId);
    if (!profile)
      throw new Error(
        'That FileMaker connection no longer exists. Refresh the Connections view and try again.'
      );
    const metadata = await this.fmClient.getLayoutMetadata(profile, layout, {
      recordHistory: false
    });
    const response =
      metadata.response && typeof metadata.response === 'object'
        ? (metadata.response as Record<string, unknown>)
        : {};
    const parsed = designerLayoutMetadata(layout, metadata);
    const valueLists = extractValueLists({
      valueLists: metadata.valueLists ?? response.valueLists
    });
    return {
      fields: parsed.fields.map((field) => ({
        name: field.name,
        ...(field.type === undefined ? {} : { type: String(field.type) }),
        ...(field.kind === undefined ? {} : { kind: field.kind }),
        global: field.global === true,
        options: field.options ?? []
      })),
      portals: parsed.portals,
      valueLists: valueLists.map((list) => ({
        name: list.name,
        values: list.values.map((item) => item.value)
      }))
    };
  }

  private async browse(requestedOffset?: number, requestedLimit?: number): Promise<void> {
    if (this.browsing) return;
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(requestedLimit ?? this.target.limit) || DEFAULT_LIMIT)
    );
    const offset = Math.max(1, Math.trunc(requestedOffset ?? this.target.offset) || 1);
    this.target = { ...this.target, limit, offset };
    const target = this.target;
    const revision = this.revision;
    this.browsing = true;
    await this.post({ type: 'busy', message: 'Reading records…' });
    try {
      const profile = await this.profileStore.getProfile(target.profileId);
      if (!profile)
        throw new Error(
          'That FileMaker connection no longer exists. Refresh the Connections view and try again.'
        );
      // Browse is a plain record listing: it sends no find body.
      const result = await this.fmClient.listRecords(profile, target.layout, {
        limit,
        offset
      });
      // A layout switch while this read was in flight wins: its answer is never shown.
      if (revision !== this.revision) return;
      await this.post({
        type: 'records',
        payload: {
          offset,
          limit,
          foundCount: result.dataInfo?.foundCount ?? result.data.length,
          returnedCount: result.dataInfo?.returnedCount ?? result.data.length,
          records: result.data.map((record) => ({
            recordId: record.recordId,
            ...(record.modId === undefined ? {} : { modId: record.modId }),
            fields: record.fieldData
          }))
        }
      });
    } finally {
      this.browsing = false;
    }
  }

  private async post(message: unknown): Promise<void> {
    if (this.disposed) return;
    await this.panel.webview.postMessage(message);
  }
}

/** The page: a tab for each everyday section, with results the host sends. */
export function renderLayoutWorkspace(
  webview: vscode.Webview,
  context: vscode.ExtensionContext
): string {
  const nonce = createNonce();
  const script = webview.asWebviewUri(
    vscode.Uri.joinPath(
      context.extensionUri,
      'dist',
      'webviews',
      'layoutWorkspace',
      'ui',
      'main.js'
    )
  );
  const tab = (id: LayoutWorkspaceTab, label: string) =>
    `<button role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${id === 'fields'}" data-tab="${id}">${label}</button>`;
  const section = (id: LayoutWorkspaceTab, body: string) =>
    `<section role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}" tabindex="0"${id === 'fields' ? '' : ' hidden'}>${body}</section>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta http-equiv="Content-Security-Policy" content="${buildWebviewCsp(webview, { nonce, allowInlineStyleWithNonce: true })}"/>
<title>Layout Workspace</title><style nonce="${nonce}">
body{max-width:1000px;margin:0 auto;padding:24px;font-family:var(--vscode-font-family)}h1{margin-bottom:4px}h2{font-size:1em;margin-top:20px}[role=tablist]{display:flex;gap:4px;border-bottom:1px solid var(--vscode-panel-border);margin:16px 0}button{cursor:pointer}[role=tab]{background:transparent;border:1px solid transparent;border-bottom:none;padding:8px 14px;color:var(--vscode-foreground)}[role=tab][aria-selected=true]{border-color:var(--vscode-panel-border);border-bottom:1px solid var(--vscode-editor-background);margin-bottom:-1px;font-weight:bold}[role=tabpanel]{padding:8px 0}table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--vscode-panel-border);padding:4px 8px;text-align:left;vertical-align:top;font-size:0.95em}th{background:var(--vscode-keybindingTable-headerBackground,transparent)}code{white-space:pre-wrap;overflow-wrap:anywhere}.muted{opacity:0.8}.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0}.status{white-space:pre-wrap}.status.error{color:var(--vscode-errorForeground)}ul.fields{list-style:none;padding-left:0}ul.fields li{padding:4px 0;border-bottom:1px solid var(--vscode-panel-border)}
</style></head><body><h1>Layout Workspace</h1><p id="workspace-source" class="muted">Choose a layout in Connections to start.</p>
<div role="tablist" aria-label="Layout workspace sections">${tab('fields', 'Fields')}${tab('browse', 'Browse')}${tab('find', 'Find')}${tab('scripts', 'Scripts')}</div>
${section(
  'fields',
  `<p id="fields-loading" class="muted">Reading the layout’s fields…</p><ul id="fields-list" class="fields"></ul><div id="portals-block" hidden><h2>Related portals</h2><ul id="portals-list" class="fields"></ul></div><div id="value-lists-block" hidden><h2>Value lists</h2><ul id="value-lists-list" class="fields"></ul></div>`
)}
${section(
  'browse',
  `<div class="actions"><button type="button" id="browse-run">Browse records</button><label for="browse-limit">Records per page</label><input id="browse-limit" type="number" min="1" max="${MAX_LIMIT}" value="${DEFAULT_LIMIT}"/></div><div class="actions"><button type="button" id="browse-prev" disabled>Previous</button><button type="button" id="browse-next" disabled>Next</button></div><p id="browse-summary" class="muted"></p><div id="browse-table"></div>`
)}
${section(
  'find',
  `<p>Find records in this layout in the Query Builder. It opens with this connection and layout already chosen, and a find with no value is not sent.</p><div class="actions"><button type="button" id="open-find">Open Query Builder</button></div>`
)}
${section(
  'scripts',
  `<p>Run a FileMaker script against this layout in the Script Runner. It opens with this connection and layout already chosen and keeps choosing the transport for you.</p><div class="actions"><button type="button" id="open-scripts">Open Script Runner</button></div>`
)}
<p id="status" class="status" role="status" tabindex="-1"></p>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
}
