import * as vscode from 'vscode';
import {
  loadConnectionProfileTemplate,
  PROFILE_TEMPLATE_LOCKED_FIELDS
} from '../../services/profileTemplate';
import { originOf } from './credentials';
import type { WizardContext } from './context';
import { certificateAddress, sendCertificateState } from './certificates';
import { profileSecretId } from '../../utils/credentialBinding';
import { ADK_PROJECT_FILE } from '../../services/adkProject';

export async function sendInit(ctx: WizardContext): Promise<void> {
  await ctx.panel.webview.postMessage({
    type: 'init',
    testPolicy: ctx.options.getTestPolicy?.() ?? 'warn',
    // In Restricted Mode the page shows a notice at the top (see RESTRICTED_NOTICE in the page).
    restricted: !vscode.workspace.isTrusted
  });
}

export async function sendLoadProfile(
  ctx: WizardContext,
  options: {
    onlyIfPristine?: boolean;
    refreshAfterSave?: boolean;
    preserveDraft?: boolean;
    saveError?: string;
  } = {}
): Promise<boolean> {
  ctx.templateOrigins.clear();
  ctx.certificateTarget = ctx.editingProfile ? certificateAddress(ctx.editingProfile) : undefined;
  ctx.certState = ctx.editingProfile
    ? {
        pin: ctx.editingProfile.pinnedCertSha256
          ? {
              sha256: ctx.editingProfile.pinnedCertSha256,
              allowExpired: ctx.editingProfile.pinnedCertAllowExpired === true
            }
          : undefined,
        legacy: ctx.editingProfile.allowSelfSigned === true
      }
    : { legacy: false };
  const profile = ctx.editingProfile;
  const targetVersion = ctx.targetVersion;
  const isCurrent = () =>
    !ctx.disposed && targetVersion === ctx.targetVersion && profile === ctx.editingProfile;
  if (profile) {
    const hasPassword = Boolean(
      await ctx.secretStore.getPassword(profileSecretId(profile)).catch((error: unknown) => {
        // The form still needs the save result when credential storage is unavailable.
        if (!options.saveError && !options.refreshAfterSave) throw error;
        return undefined;
      })
    );
    if (!isCurrent()) return false;
    const posted = await ctx.panel.webview.postMessage({
      type: 'loadProfile',
      targetVersion,
      payload: profile,
      hasPassword,
      saving: ctx.savingProfileIds.has(profile.id),
      ...(options.refreshAfterSave ? { refreshAfterSave: true } : {}),
      ...(options.preserveDraft ? { preserveDraft: true } : {}),
      ...(options.saveError ? { saveError: options.saveError } : {})
    });
    if (isCurrent()) await sendCertificateState(ctx);
    return posted;
  }
  const posted = await ctx.panel.webview.postMessage({
    type: 'loadProfile',
    ...(options.onlyIfPristine ? { onlyIfPristine: true } : {}),
    ...(options.saveError ? { saving: false, saveError: options.saveError } : {})
  });
  if (!isCurrent()) return posted;
  await sendCertificateState(ctx);

  if (ctx.options.prefill) {
    if (!vscode.workspace.isTrusted || !isCurrent()) return posted;
    const { serverUrl, database, username } = ctx.options.prefill;
    const origin = originOf(serverUrl);
    if (origin) ctx.templateOrigins.add(origin);
    await ctx.panel.webview.postMessage({
      type: 'loadTemplate',
      payload: {
        template: { serverUrl, database, username },
        sourcePath: ADK_PROJECT_FILE,
        hosts: [...ctx.templateOrigins],
        lockedFields: []
      }
    });
    return posted;
  }

  const result = await loadConnectionProfileTemplate();
  if (!isCurrent()) return posted;
  if (result.warning) {
    ctx.logger.warn('Profile template ignored.', {
      sourcePath: result.sourcePath,
      message: result.warning
    });
    await ctx.panel.webview.postMessage({
      type: 'templateWarning',
      message: result.warning
    });
    return posted;
  }

  if (result.template) {
    for (const origin of [
      originOf(result.template.serverUrl),
      originOf(result.template.proxyEndpoint)
    ]) {
      if (origin) {
        ctx.templateOrigins.add(origin);
      }
    }
    await ctx.panel.webview.postMessage({
      type: 'loadTemplate',
      payload: {
        template: result.template,
        sourcePath: result.sourcePath,
        hosts: [...ctx.templateOrigins],
        lockedFields: result.template.locked ? PROFILE_TEMPLATE_LOCKED_FIELDS : []
      }
    });
  }
  return posted;
}
