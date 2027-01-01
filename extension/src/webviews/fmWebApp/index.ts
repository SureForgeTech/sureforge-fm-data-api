import * as vscode from 'vscode';
import {
  intakeDefinitionSchema,
  isCatalogueIntakeLayout,
  standardFieldsCss,
  type IntakeDefinition,
  type IntakeField,
  type IntakeRelatedGroup,
  type LayoutDefinition
} from '@fmweb/shared';
import { escapeHtml } from '../../utils/escapeHtml';
import { buildWebviewCsp, createNonce } from '../common/csp';
import { editableAppFields, editableRelatedGroups } from '../../services/fmWebAppModel';
import { editorForm } from './pageIds';

export interface AppEditorActions {
  initiallyUnsaved?: boolean;
  connectionNotice?: string;
  save(definition: IntakeDefinition): Promise<void>;
  run(action: 'preview' | 'export' | 'layout' | 'filemaker'): Promise<void>;
  assertAvailable(): void;
  changeSource?(source?: 'filemaker' | 'draft' | 'sample'): Promise<void>;
}

export class FmWebAppPanel {
  private static current: FmWebAppPanel | undefined;
  private busy = false;
  private disposed = false;
  private needsSave: boolean;
  private readonly fields: IntakeField[];
  private readonly related: IntakeRelatedGroup[];
  /** Whether the saved app names a FileMaker layout of its own, rather than sample fields. */
  private readonly mapped: boolean;

  static revealIfOpen(): boolean {
    if (!this.current) return false;
    this.current.panel.reveal(vscode.ViewColumn.One);
    return true;
  }

  static open(
    context: vscode.ExtensionContext,
    definition: IntakeDefinition,
    layout: LayoutDefinition,
    actions: AppEditorActions,
    draft?: { unmatched: string[] }
  ): void {
    if (this.revealIfOpen()) return;
    const panel = vscode.window.createWebviewPanel(
      'filemakerFmWebApp',
      `FM Web App — ${definition.title}`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(context.extensionUri, 'dist', 'webviews', 'fmWebApp', 'ui')
        ]
      }
    );
    const editor = new FmWebAppPanel(panel, definition, layout, actions);
    this.current = editor;
    context.subscriptions.push(panel);
    panel.webview.html = renderAppEditor(
      panel.webview,
      context,
      definition,
      editor.fields,
      layout.fmLayoutName,
      draft,
      editor.related,
      editor.needsSave,
      actions.connectionNotice
    );
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly original: IntakeDefinition,
    layout: LayoutDefinition,
    private readonly actions: AppEditorActions
  ) {
    this.needsSave = actions.initiallyUnsaved ?? false;
    this.fields = editableAppFields(original, layout);
    this.related = editableRelatedGroups(original, layout);
    this.mapped = Boolean(layout.fmLayoutName?.trim()) && !isCatalogueIntakeLayout(layout.id);
    panel.onDidDispose(() => {
      this.disposed = true;
      FmWebAppPanel.current = undefined;
    });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.receive(message);
    });
  }

  private async receive(message: unknown): Promise<void> {
    if (this.busy || this.disposed) return;
    this.busy = true;
    try {
      this.actions.assertAvailable();
      if (!message || typeof message !== 'object' || Array.isArray(message))
        throw new Error('Invalid app editor request.');
      const request = message as Record<string, unknown>;
      if (
        ![
          'save',
          'preview',
          'export',
          'layout',
          'source',
          'draft',
          'sample',
          'filemaker',
          'publish'
        ].includes(String(request.action)) ||
        Object.keys(request).some((key) => !['action', 'definition'].includes(key))
      )
        throw new Error('Unsupported app editor action.');
      if (
        request.action === 'source' ||
        request.action === 'draft' ||
        request.action === 'sample'
      ) {
        const label =
          request.action === 'draft'
            ? 'Draft form'
            : request.action === 'sample'
              ? 'Try sample fields'
              : 'Choose fields';
        const answer = await vscode.window.showWarningMessage(
          `${label}? Unsaved edits in this tab will be discarded. Your saved app stays unchanged until you save the replacement.`,
          { modal: true },
          label
        );
        if (answer === label) {
          this.panel.dispose();
          await this.actions.changeSource?.(
            request.action === 'draft'
              ? 'draft'
              : request.action === 'sample'
                ? 'sample'
                : undefined
          );
        } else
          await this.panel.webview.postMessage({
            type: 'unchanged',
            message: 'Field source unchanged. Your edits remain in this tab.'
          });
        return;
      }
      if (request.action === 'publish') {
        if (this.needsSave)
          throw new Error('Save your changes before preparing this form for publishing.');
        if (this.mapped) {
          await vscode.commands.executeCommand('filemakerDataApiTools.publishPortal', {
            starterId: this.original.id,
            action: 'publish'
          });
        } else {
          void vscode.window.showWarningMessage(
            'This form still uses sample fields. Choose FileMaker fields to map it to a FileMaker layout, save the form, then select Publish.'
          );
        }
        if (!this.disposed)
          await this.panel.webview.postMessage({
            type: 'unchanged',
            message: 'Choose where to publish on the page that opened.'
          });
        return;
      }
      // Two pages with the same identifier are named here: the generic label-and-limit
      // message that follows would point at labels and character limits, not at the pages.
      const pageIds = new Set<string>();
      const clash = ((request.definition as { pages?: Array<{ id: string }> }).pages ?? []).find(
        (page) => {
          if (pageIds.has(page.id)) return true;
          pageIds.add(page.id);
          return false;
        }
      );
      if (clash)
        throw new Error(
          `Two pages of this form share the identifier “${clash.id}”. Each page needs its own identifier.`
        );
      const checked = intakeDefinitionSchema.safeParse(request.definition);
      // The friendly prefix stays, but the schema's own message must not be swallowed: a
      // visibility rule conflict says so instead of pointing at labels and character limits.
      if (!checked.success) {
        if (
          checked.error.issues.some(
            (issue) =>
              issue.code === 'too_big' && issue.path.length === 1 && issue.path[0] === 'related'
          )
        )
          throw new Error('A form can include up to 5 related portals');
        if (
          checked.error.issues.some(
            (issue) =>
              issue.code === 'too_big' &&
              issue.path.length === 3 &&
              issue.path[0] === 'related' &&
              issue.path[2] === 'fields'
          )
        )
          throw new Error('Choose up to 10 fields from one portal');
        // A jump broken by a moved or deleted page or input says exactly which part broke and
        // what to fix, without the generic label-and-limit prefix over it.
        const jumps = checked.error.issues.filter(
          (issue) => issue.path[0] === 'pages' && issue.path[2] === 'branch'
        );
        if (jumps.length) throw new Error(jumps.map((issue) => issue.message).join(' '));
        // The same for a follow-up on a page that takes no submissions.
        const followUps = checked.error.issues.filter(
          (issue) =>
            issue.path.length === 1 &&
            (issue.path[0] === 'confirmation' || issue.path[0] === 'postSubmitScript')
        );
        if (followUps.length && checked.error.issues.length === followUps.length)
          throw new Error(
            `${followUps.map((issue) => issue.message).join(' ')} Turn it off, or let visitors add records.`
          );
        throw new Error(
          `Check the form title, labels and character limits. Single-choice fields need 1–100 unique choices, each at most 200 characters. ${checked.error.issues.map((issue) => issue.message).join(' ')}`
        );
      }
      const definition = checked.data;
      if (
        definition.id !== this.original.id ||
        definition.layoutId !== this.original.layoutId ||
        definition.environmentId !== this.original.environmentId ||
        definition.fields.some(
          (field) =>
            !this.fields.some(
              (allowed) => allowed.id === field.id && allowed.fmFieldName === field.fmFieldName
            )
        )
      ) {
        throw new Error('Choose fields from this app’s source layout.');
      }
      if (
        (definition.related ?? []).some(
          (group) =>
            !this.related.some(
              (allowed) =>
                allowed.id === group.id &&
                allowed.portal === group.portal &&
                group.fields.every((field) =>
                  allowed.fields.some(
                    (item) => item.id === field.id && item.fmFieldName === field.fmFieldName
                  )
                )
            )
        )
      )
        throw new Error('Choose related fields from this app’s source portals.');
      if (!definition.title.trim() || definition.fields.some((field) => !field.label.trim()))
        throw new Error('Give the event and every included field a visible label.');
      await this.actions.save(definition);
      this.needsSave = false;
      if (request.action !== 'save')
        await this.actions.run(request.action as 'preview' | 'export' | 'layout' | 'filemaker');
      if (!this.disposed)
        await this.panel.webview.postMessage({
          type: 'saved',
          message:
            request.action === 'save'
              ? 'App saved.'
              : 'App saved. Follow the action’s status in VS Code.'
        });
    } catch (error) {
      if (!this.disposed)
        await this.panel.webview.postMessage({
          type: 'error',
          message: error instanceof Error ? error.message : 'Could not save the app.'
        });
    } finally {
      this.busy = false;
    }
  }
}

export function renderAppEditor(
  webview: vscode.Webview,
  context: vscode.ExtensionContext,
  definition: IntakeDefinition,
  fields: IntakeField[],
  sourceName = 'Sample fields',
  draft?: { unmatched: string[] },
  related: IntakeRelatedGroup[] = definition.related ?? [],
  initiallyUnsaved = false,
  connectionNotice?: string
): string {
  const nonce = createNonce();
  const script = webview.asWebviewUri(
    vscode.Uri.joinPath(context.extensionUri, 'dist', 'webviews', 'fmWebApp', 'ui', 'main.js')
  );
  const selected = new Set(definition.fields.map((field) => field.id));
  // A form saved with two pages sharing an identifier is shown with every page on an
  // identifier of its own, so that it still opens and still saves.
  const editor = editorForm(definition);
  const pages = editor.pages.length
    ? editor.pages
    : [{ id: 'page-1', title: '', description: '', branch: undefined }];
  // A form that was saved with two pages sharing an identifier says so: the editor shows it
  // with every page on an identifier of its own, and the author saves that.
  const sharedNotice = editor.shared.length
    ? `<p role="note">Pages of this form shared an identifier: ${editor.shared.map((id) => `“${escapeHtml(id)}”`).join(', ')}. Every page that has a field of its own is shown on an identifier of its own now, so the form can be saved again.</p>`
    : '';
  // A page that shared its identifier with another one and had no field of its own is shown
  // as that other page, or left out when no field named the identifier at all. The author is
  // told which pages went where, so nothing disappears without a word.
  const foldedNotice = editor.folded.length
    ? `<p role="note">A page that could not keep a field of its own is shown as the page it shared the identifier with: ${editor.folded.map((name) => `“${escapeHtml(name)}”`).join(', ')}. The form keeps the fields of both.</p>`
    : '';
  const leftOutNotice = editor.leftOut.length
    ? `<p role="note">No field of this form named a page that shared its identifier with another one, so these pages are not shown: ${editor.leftOut.map((name) => `“${escapeHtml(name)}”`).join(', ')}. The form saves without them.</p>`
    : '';
  const recordRule = (definition.views?.list ?? definition.views?.detail)?.filter[0];
  const accessOptions = (access: 'public' | 'staff' | 'customer' = 'public') =>
    `<option value="public"${access === 'public' ? ' selected' : ''}>Anyone with the link</option><option value="staff"${access === 'staff' ? ' selected' : ''}>Signed-in staff only</option><option value="customer"${access === 'customer' ? ' selected' : ''}>Signed-in customers: their own records</option>`;
  // Settings that apply to one input type are grouped in data-kinds containers. They start hidden
  // unless the saved field has that type; the page script keeps them in step with Input type.
  // A signature is saved as a file field that asks for a drawing.
  const inputType = (field: IntakeField): string => (field.signature ? 'signature' : field.kind);
  const forKinds = (kinds: string, kind: string) =>
    ` data-kinds="${kinds}"${kinds.split(' ').includes(kind) ? '' : ' hidden'}`;
  const input = (id: string, label: string, value: string, max: number): string =>
    `<label for="${id}">${label}</label><input id="${id}" value="${escapeHtml(value)}" maxlength="${max}" required />`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta http-equiv="Content-Security-Policy" content="${buildWebviewCsp(webview, { nonce, allowInlineStyleWithNonce: true })}"/>
<title>Create FM Web App</title><style nonce="${nonce}">${standardFieldsCss(true)}
body{max-width:1000px;margin:0 auto;padding:24px}label{display:block;margin-top:12px}input,select,textarea{box-sizing:border-box;max-width:100%;width:100%}input[type=checkbox]{width:auto}fieldset{margin:16px 0;padding:16px;border:1px solid var(--vscode-panel-border)}.actions{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}.field-title{display:flex;align-items:center;gap:8px}.field-title label{margin:0}.field-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 20px}.wide{grid-column:1/-1}code{white-space:pre-wrap;overflow-wrap:anywhere}button{cursor:pointer}#status{white-space:pre-wrap}#status.error{color:var(--vscode-errorForeground)}@media(max-width:600px){.field-grid{grid-template-columns:1fr}}
</style></head><body class="fm-page"><h1>Create FM Web App</h1><p>Select fields, customize your form, then save and preview.</p><p>Field layout: <strong>${escapeHtml(sourceName)}</strong></p>
<p role="note">Save and preview uses sample submissions. Save to FileMaker enables real record creation only after you confirm the connection and layout in VS Code.</p>
${connectionNotice ? `<p role="note" id="connection-notice">${escapeHtml(connectionNotice)}</p>` : ''}
${draft ? '<p role="note">Review the suggested field mappings and required settings before saving.</p>' : ''}
${draft?.unmatched.length ? `<p>Check these requests against your FileMaker fields: ${escapeHtml(draft.unmatched.join(', '))}.</p>` : ''}
<form id="app-form"><button type="button" data-action="sample">Try sample fields</button><button type="button" data-action="source">Choose FileMaker fields</button><button type="button" data-action="draft">Draft form from a prompt</button><fieldset><legend>Form and branding</legend>
${input('title', 'Form title', definition.title, 160)}
<label for="description">Description</label><textarea id="description" maxlength="2000">${escapeHtml(definition.description)}</textarea>
<label for="organization">Organization</label><input id="organization" maxlength="120" value="${escapeHtml(definition.branding?.organizationName ?? '')}"/>
<label for="accent">Accent color</label><input id="accent" type="color" value="${escapeHtml(definition.branding?.accentColor ?? '#215EA6')}"/>
${input('submit-label', 'Submit button text', definition.submitLabel, 80)}
${input('success-message', 'Success message', definition.successMessage, 1000)}
</fieldset><fieldset><legend>Pages</legend>
<p>One page shows the whole form. Add pages to turn it into steps: each field names the page it is on, and the form shows one page at a time. A new page starts with the form's last field, and every page keeps a field of its own: when the last field is the only field of its page, the page before it gives its last field to that page, so the questions stay in the same order. Removing a page moves its fields to the page before (or to the one after, for the first page). A page can also jump ahead: choose one of its single-choice inputs and the value that sends the visitor to a later page instead of the next one - any other value walks on in order.</p>
${sharedNotice}${foldedNotice}${leftOutNotice}<div id="pages">${pages
    .map((page, index) => {
      // The jump controls offer this page's single-choice inputs and the pages after it;
      // the saved rule is selected back into them so reopening a form shows its jump.
      const singleChoice = editor.definition.fields.filter(
        (field) =>
          field.pageId === page.id && field.kind === 'select' && field.display !== 'checkbox'
      );
      const controller = page.branch
        ? editor.definition.fields.find((field) => field.id === page.branch!.fieldId)
        : undefined;
      const later = pages.slice(index + 1);
      return `<div class="app-page" data-page-id="${escapeHtml(page.id)}">
<div class="field-title"><label for="page-title-${index}">Page ${index + 1} title</label><input id="page-title-${index}" class="page-title" maxlength="120" value="${escapeHtml(page.title ?? '')}" placeholder="optional" /></div>
<div class="actions"><button type="button" data-page-move="up" aria-label="Move page ${index + 1} up">Move up</button><button type="button" data-page-move="down" aria-label="Move page ${index + 1} down">Move down</button><button type="button" data-page-remove aria-label="Remove page ${index + 1}"${pages.length > 1 ? '' : ' hidden'}>Remove page (fields move to the page before)</button></div>
<div class="branch" data-branch-row>
<label>Jump when this page's input matches
<select class="branch-field">
<option value="">(always continue to the next page)</option>${singleChoice.map((field) => `<option value="${escapeHtml(field.id)}"${page.branch?.fieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`).join('')}
</select></label>
<div class="branch-when"${page.branch ? '' : ' hidden'}>
<label>…equals
<select class="branch-choice">
<option value="">(choose the value)</option>${(controller?.options ?? []).map((option) => `<option value="${escapeHtml(option)}"${page.branch?.equals === option ? ' selected' : ''}>${escapeHtml(option)}</option>`).join('')}
</select></label>
<label>…go to
<select class="branch-target">
<option value="">(choose the later page)</option>${later.map((target, offset) => `<option value="${escapeHtml(target.id)}"${page.branch?.targetPageId === target.id ? ' selected' : ''}>${escapeHtml(target.title || `Page ${index + offset + 2}`)}</option>`).join('')}
</select></label>
</div>
</div>
</div>`;
    })
    .join('')}</div>
<div class="actions"><button type="button" data-page-add>Add page</button></div>
</fieldset><fieldset><legend>Adding and changing records</legend>
<label for="record-use">What people can do</label>
<select id="record-use"><option value="">Visitors add records, and staff can change them</option><option value="no-new"${definition.recordUse === 'no-new' ? ' selected' : ''}>Show records only: nobody adds any, but staff can change them</option><option value="read-only"${definition.recordUse === 'read-only' ? ' selected' : ''}>Show records only: nobody adds or changes any</option></select>
<p>Choose “show records only” for things like jobs or invoices. The form’s own page then leads to the record list, or to the staff area when visitors have no list. A confirmation email or a script after each submission needs a form that accepts new records.</p>
</fieldset><fieldset><legend>Record pages</legend>
<p>Optional: a list of records and one record’s detail page, over the fields you allow. The server shows only those fields and only records matching the rule - a visitor cannot ask for anything else. A saved form without record pages stays a form alone.</p>
<div class="field-grid">
<div class="wide"><label for="list-fields">List page fields</label>
<div id="list-fields">${definition.fields.map((field) => `<label><input type="checkbox" class="list-field" data-field-id="${escapeHtml(field.id)}" ${definition.views?.list?.fields.includes(field.id) ? 'checked' : ''}/> ${escapeHtml(field.label)}</label>`).join(' ')}</div></div>
<div><label for="list-filter-field">Record rule: show records where</label>
<select id="list-filter-field" class="list-filter-field"><option value="">(every record)</option>${definition.fields.map((field) => `<option value="${escapeHtml(field.id)}"${recordRule?.fieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`).join('')}</select></div>
<div><label for="list-filter-value">equals</label><input id="list-filter-value" class="list-filter-value" maxlength="200" value="${escapeHtml(recordRule?.equals ?? '')}" placeholder="leave blank to match an empty value" /></div>
<div><label for="list-access">Who can open the list</label>
<select id="list-access" class="list-access">${accessOptions(definition.views?.list?.access)}</select></div>
<div><label for="list-page-size">Records per page</label><input id="list-page-size" class="list-page-size" type="number" min="1" max="100" value="${definition.views?.list?.pageSize ?? 20}" /></div>
<div class="wide"><label for="detail-fields">Detail page fields</label>
<div id="detail-fields">${definition.fields.map((field) => `<label><input type="checkbox" class="detail-field" data-field-id="${escapeHtml(field.id)}" ${definition.views?.detail?.fields.includes(field.id) ? 'checked' : ''}/> ${escapeHtml(field.label)}</label>`).join(' ')}</div></div>
<div><label for="detail-access">Who can open the detail page</label>
<select id="detail-access" class="detail-access">${accessOptions(definition.views?.detail?.access)}</select></div>
<div><label for="customer-email-field">Customer email field</label>
<select id="customer-email-field"><option value="">(choose an email field)</option>${definition.fields
    .filter((field) => field.kind === 'email' && !field.omitFromWrite)
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.views?.customerEmailFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
</div>
</fieldset><fieldset><legend>Confirmation email</legend>
<p>Optional: a confirmation to the address the visitor types. The subject and body can mention any field as {field id}. The private preview shows the message instead of sending it.</p>
<div class="field-grid">
<div><label for="confirm-address">Send to the field</label>
<select id="confirm-address" class="confirm-address"><option value="">(no confirmation)</option>${definition.fields.map((field) => `<option value="${escapeHtml(field.id)}"${definition.confirmation?.addressFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`).join('')}</select></div>
<div class="wide"><label for="confirm-subject">Subject</label><input id="confirm-subject" class="confirm-subject" maxlength="200" value="${escapeHtml(definition.confirmation?.subject ?? '')}" placeholder="Thanks, {name}" /></div>
<div class="wide"><label for="confirm-body">Message</label><textarea id="confirm-body" class="confirm-body" maxlength="5000" placeholder="Hello {name}, we received your submission.">${escapeHtml(definition.confirmation?.body ?? '')}</textarea></div>
</div>
</fieldset><fieldset><legend>Post-submission script</legend>
<p>Optional: the ONE approved FileMaker script the deployment runs after each accepted submission, on the record it just created. The name lives in the saved app - no request can name a script. A script that fails leaves the record standing and the visitor is told.</p>
<div class="field-grid">
<div class="wide"><label for="post-script">Approved script name</label><input id="post-script" class="post-script" maxlength="100" value="${escapeHtml(definition.postSubmitScript?.name ?? '')}" placeholder="(none)" /></div>
</div>
</fieldset>${
    related.length
      ? `<h2>Related rows</h2><p>Choose up to five portals and the fields each row accepts. FileMaker names stay unchanged.</p>
${related
  .map(
    (
      group,
      index
    ) => `<fieldset class="app-related" data-related="${index}"><legend>${escapeHtml(group.portal)}</legend>
<label><input type="checkbox" class="include-related" ${definition.related?.some((item) => item.id === group.id) ? 'checked' : ''}/> Include this portal</label>
<label>Label<input class="related-label" value="${escapeHtml(group.label)}" maxlength="200" required /></label>
<label>Help text<textarea class="related-help" maxlength="1000">${escapeHtml(group.helpText)}</textarea></label>
<label>Minimum rows<input class="related-min" type="number" min="0" max="10" value="${group.minRows}" required /></label>
<label>Maximum rows<input class="related-max" type="number" min="1" max="20" value="${group.maxRows}" required /></label>
<label>Page<select class="pageof">${pages.map((page) => `<option value="${escapeHtml(page.id)}"${editor.pageOfGroup.get(group.id) === page.id ? ' selected' : ''}>${escapeHtml(page.title || page.id)}</option>`).join('')}</select></label>
${group.fields.map((field, fieldIndex) => `<label><input type="checkbox" class="related-field" data-field="${fieldIndex}" ${(definition.related?.some((item) => item.id === group.id) ? definition.related.find((item) => item.id === group.id)?.fields.some((item) => item.fmFieldName === field.fmFieldName) : fieldIndex < 10) ? 'checked' : ''}/> ${escapeHtml(field.label)} <code>${escapeHtml(field.fmFieldName)}</code></label>`).join('')}
</fieldset>`
  )
  .join('')}`
      : ''
  }<h2>Form fields</h2><p>Uncheck fields to exclude them. Use Move up or Move down to change their order. FileMaker names stay unchanged.</p>
<div id="fields">${fields
    .map(
      (
        field,
        index
      ) => `<fieldset class="app-field" data-field="${index}"><legend>${escapeHtml(field.label)}</legend>
<div class="field-title"><input type="checkbox" id="include-${index}" class="include" ${selected.has(field.id) ? 'checked' : ''}/><label for="include-${index}">Include field</label></div><p>FileMaker field: <code>${escapeHtml(field.fmFieldName)}</code></p>
<div class="field-grid"><div><label for="label-${index}">Label</label><input id="label-${index}" class="field-label" maxlength="200" required value="${escapeHtml(field.label)}"/></div>
<div><label for="pageof-${index}">Page</label><select id="pageof-${index}" class="pageof">${pages.map((page, pageIndex) => `<option value="${escapeHtml(page.id)}"${(editor.pageOfField.get(field.id) ?? pages[0]!.id) === page.id ? ' selected' : ''}>${escapeHtml(page.title || `Page ${pageIndex + 1}`)}</option>`).join('')}</select></div>
<div><label for="kind-${index}">Input type</label><select id="kind-${index}" class="kind">${['text', 'email', 'number', 'date', 'textarea', 'select', 'file', 'signature'].map((kind) => `<option value="${kind}" ${inputType(field) === kind ? 'selected' : ''}>${{ text: 'Text', email: 'Email', number: 'Number', date: 'Date', textarea: 'Long text', select: 'Choice', file: 'File upload', signature: 'Signature' }[kind]}</option>`).join('')}</select></div>
<div${forKinds('file', inputType(field))}><label for="maxbytes-${index}">Largest file (bytes)</label><input id="maxbytes-${index}" class="max-bytes" type="number" min="1" max="10485760" value="${field.maxBytes ?? 2097152}" /></div>
<div${forKinds('file', inputType(field))}><label for="accept-${index}">Allowed file types (comma separated)</label><input id="accept-${index}" class="accept" value="${escapeHtml((field.accept ?? []).join(', '))}" placeholder=".pdf, image/*" /></div>
<div class="wide"><label for="help-${index}">Help text</label><input id="help-${index}" class="help" maxlength="1000" value="${escapeHtml(field.helpText)}"/></div>
<div><label for="required-${index}"><input id="required-${index}" type="checkbox" class="required" ${field.required ? 'checked' : ''}/> Required</label></div>
<div${forKinds('text', field.kind)}><label for="omit-${index}"><input id="omit-${index}" type="checkbox" class="omit" ${field.omitFromWrite ? 'checked' : ''}/> Leave out of the write</label></div>
<div class="wide"${forKinds('text', field.kind)}><p class="omit-note">A field left out of the write is still checked, but its value never reaches FileMaker and never appears in the confirmation email. A required field cannot be left out: the record needs it.</p></div>
<div><label for="length-${index}">Maximum characters</label><input id="length-${index}" class="max-length" type="number" min="1" max="10000" value="${field.maxLength}"/></div>
<div${forKinds('select', field.kind)}><label for="display-${index}">Choice style</label><select id="display-${index}" class="choice-display">${[
        ['dropdown', 'Drop-down'],
        ['radio', 'Radio buttons'],
        ['checkbox', 'Checkboxes']
      ]
        .map(
          ([value, label]) =>
            `<option value="${value}"${(field.display ?? 'dropdown') === value ? ' selected' : ''}>${label}</option>`
        )
        .join('')}</select></div>
<div class="wide"${forKinds('select', field.kind)}><label for="choices-${index}">Choices (one per line; used for Choice)</label><textarea id="choices-${index}" class="choices">${escapeHtml((field.options ?? []).join('\n'))}</textarea></div>
<div class="wide"><label for="showwhen-${index}">Show this field only when</label> <select id="showwhen-${index}" class="showwhen"><option value=""${field.showWhen ? '' : ' selected'}>the form is complete as-is</option>${definition.fields
        .filter(
          (other) =>
            other.id !== field.id && (!other.showWhen || other.id === field.showWhen?.fieldId)
        )
        .map(
          (other) =>
            `<option value="${escapeHtml(other.id)}"${field.showWhen?.fieldId === other.id ? ' selected' : ''}>${escapeHtml(other.label)} equals…</option>`
        )
        .join(
          ''
        )}</select> <input id="showwhen-value-${index}" class="showwhen-value" maxlength="200" value="${escapeHtml(field.showWhen?.equals ?? '')}" placeholder="this value" /></div>
<div class="wide"><label for="readonly-${index}">Make this field read-only in the staff editor</label> <select id="readonly-${index}" class="readonly"><option value=""${field.readOnly ? '' : ' selected'}>never</option><option value="always"${field.readOnly === 'always' ? ' selected' : ''}>always</option>${definition.fields
        .filter((other) => other.id !== field.id)
        .map(
          (other) =>
            `<option value="field:${escapeHtml(other.id)}"${field.readOnly !== 'always' && field.readOnly?.fieldId === other.id ? ' selected' : ''}>${escapeHtml(other.label)} equals…</option>`
        )
        .join(
          ''
        )}</select> <input id="readonly-value-${index}" class="readonly-value" maxlength="200" value="${escapeHtml(field.readOnly && field.readOnly !== 'always' ? field.readOnly.equals : '')}" placeholder="this value" /></div></div>
<div class="actions"><button type="button" data-move="up" aria-label="Move ${escapeHtml(field.label)} up">Move up</button><button type="button" data-move="down" aria-label="Move ${escapeHtml(field.label)} down">Move down</button></div></fieldset>`
    )
    .join('')}</div>
<fieldset><legend>Staff grid</legend><label for="staff-grid-columns">FileMaker columns, one exact field name per line</label>
<textarea id="staff-grid-columns" rows="4">${escapeHtml((definition.staffGrid?.columns ?? []).join('\n'))}</textarea>
<p>Leave blank to keep the staff list only. Unmapped columns are read-only.</p></fieldset>
<fieldset><legend>Staff dashboard</legend>
<div class="wide"><label for="dashboard-sum">Number field to sum</label> <select id="dashboard-sum"><option value="">no dashboard</option>${definition.fields
    .filter((field) => field.kind === 'number')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffDashboard?.sumFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<div class="wide"><label for="dashboard-group">Group records by</label> <select id="dashboard-group"><option value="">—</option>${definition.fields
    .filter((field) => field.kind !== 'file')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffDashboard?.groupFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<div class="wide"><label for="dashboard-filter">Exact-match filter field (optional)</label> <select id="dashboard-filter"><option value="">no filter</option>${definition.fields
    .filter((field) => field.kind !== 'file')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffDashboard?.filterFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<p>Aggregated on the server over the complete staff read. Blank amounts count as missing; blank groups stay separate from a literal “Unspecified” label.</p></fieldset>
<fieldset><legend>Staff timeline</legend>
<div class="wide"><label for="timeline-label">Span label field</label> <select id="timeline-label"><option value="">no timeline</option>${definition.fields
    .filter((field) => field.kind !== 'file')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffTimeline?.labelFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<div class="wide"><label for="timeline-start">Start Date field</label> <select id="timeline-start"><option value="">—</option>${definition.fields
    .filter((field) => field.kind === 'date')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffTimeline?.startFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<div class="wide"><label for="timeline-end">End Date field</label> <select id="timeline-end"><option value="">—</option>${definition.fields
    .filter((field) => field.kind === 'date')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffTimeline?.endFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<p>Read-only week and month spans on the staff area. To change a date, open the record.</p></fieldset>
<fieldset><legend>Staff calendar</legend>
<div class="wide"><label for="calendar-label">Event label field</label> <select id="calendar-label"><option value="">no calendar</option>${definition.fields
    .filter((field) => field.kind !== 'file')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffCalendar?.labelFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<div class="wide"><label for="calendar-start">Start Date field</label> <select id="calendar-start"><option value="">—</option>${definition.fields
    .filter((field) => field.kind === 'date')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffCalendar?.startFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<div class="wide"><label for="calendar-end">End Date field (optional)</label> <select id="calendar-end"><option value="">one-day events only</option>${definition.fields
    .filter((field) => field.kind === 'date')
    .map(
      (field) =>
        `<option value="${escapeHtml(field.id)}"${definition.staffCalendar?.endFieldId === field.id ? ' selected' : ''}>${escapeHtml(field.label)}</option>`
    )
    .join('')}</select></div>
<p>Month calendar on the staff area with one-day reschedule. Leave the end Date field empty for one-day events.</p></fieldset>
<div class="actions"><button type="button" data-action="filemaker">Save to FileMaker</button><button type="button" data-action="preview">Save and preview sample</button><button type="button" data-action="publish">Publish…</button><button type="submit" id="save" class="secondary">Save app</button></div><details><summary>Advanced tools</summary><div class="actions"><button type="button" data-action="export">Save and export app</button><button type="button" data-action="layout">Save and open source layout</button></div></details>
<p id="status" role="status" tabindex="-1">Save and preview to apply these form settings.</p></form>
<script nonce="${nonce}" id="app-model" type="application/json">${JSON.stringify({ definition: editor.definition, fields, related, initiallyUnsaved }).replace(/</g, '\\u003c')}</script>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
}
