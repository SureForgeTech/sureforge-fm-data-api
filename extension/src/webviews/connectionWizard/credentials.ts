import * as vscode from 'vscode';
import type { ConnectionProfile } from '../../types/fm';
import { isUnencryptedRemoteUrl } from '../../utils/jsonValidate';
import { PROFILE_TEMPLATE_RELATIVE_PATH } from '../../services/profileTemplate';
import { ADK_PROJECT_FILE } from '../../services/adkProject';
import type { WizardContext } from './context';
import type { WizardFormData } from './types';
import { credentialBinding, profileSecretId } from '../../utils/credentialBinding';

export function originOf(url: string | undefined): string | undefined {
  if (!url) {
    return undefined;
  }
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * True when the saved credentials of the profile being edited would now go to a different
 * server or user than the ones they were saved for.
 */
export function credentialBindingChanged(ctx: WizardContext, data: WizardFormData): boolean {
  const editing = ctx.editingProfile;
  if (!editing) {
    return false;
  }

  return (
    credentialBinding(editing) !==
    credentialBinding({
      ...editing,
      authMode: data.authMode,
      serverUrl: data.serverUrl,
      proxyEndpoint: data.proxyEndpoint,
      username: data.username,
      database: data.database,
      apiBasePath: data.apiBasePath,
      apiVersionPath: data.apiVersionPath
    })
  );
}

/**
 * A proxy may need no key. When the connection being edited never had one, there is no saved secret
 * that could follow it to a new address, so nothing has to be typed again.
 */
export async function isKeylessProxy(ctx: WizardContext, data: WizardFormData): Promise<boolean> {
  const editing = ctx.editingProfile;
  return (
    data.authMode === 'proxy' &&
    editing?.authMode === 'proxy' &&
    !(await ctx.secretStore.getProxyApiKey(profileSecretId(editing)))
  );
}

/** The database or API path (not only the address and user) decides what AI tools could reach. */
export function dataTargetChanged(before: ConnectionProfile, after: ConnectionProfile): boolean {
  const norm = (value: string | undefined, fallback: string): string =>
    (value ?? '').trim() || fallback;
  return (
    before.database.trim() !== after.database.trim() ||
    norm(before.apiBasePath, '/fmi/data') !== norm(after.apiBasePath, '/fmi/data') ||
    norm(before.apiVersionPath, 'vLatest') !== norm(after.apiVersionPath, 'vLatest')
  );
}

async function isKnownOrigin(ctx: WizardContext, origin: string): Promise<boolean> {
  const profiles = await ctx.profileStore.listProfiles();
  return profiles.some(
    (profile) =>
      originOf(profile.serverUrl) === origin || originOf(profile.proxyEndpoint) === origin
  );
}

/**
 * Credentials are about to be stored for, or sent to, this address. Ask first when the
 * address came from the workspace rather than from the user, or when it is a remote
 * http:// address that would carry them unencrypted.
 */
export async function confirmCredentialTargets(
  ctx: WizardContext,
  targets: Array<string | undefined>
): Promise<boolean> {
  for (const target of new Set(targets)) {
    if (!(await confirmCredentialTarget(ctx, target))) {
      return false;
    }
  }
  return true;
}

async function confirmCredentialTarget(
  ctx: WizardContext,
  target: string | undefined
): Promise<boolean> {
  const origin = originOf(target);
  if (!target || !origin) {
    return true;
  }

  if (ctx.templateOrigins.has(origin) && !(await isKnownOrigin(ctx, origin))) {
    const source = ctx.options.prefill ? ADK_PROJECT_FILE : PROFILE_TEMPLATE_RELATIVE_PATH;
    const answer = await vscode.window.showWarningMessage(
      `Your credentials would go to ${origin}.\n\nThis address came from the workspace file ${source}, not from you. Only continue if you trust this server.`,
      { modal: true },
      'Continue'
    );
    if (answer !== 'Continue') {
      return false;
    }
  }

  if (isUnencryptedRemoteUrl(target)) {
    const answer = await vscode.window.showWarningMessage(
      `${origin} uses unencrypted http://.\n\nYour password or API key would be sent in clear text and could be read on the network.`,
      { modal: true },
      'Continue anyway'
    );
    if (answer !== 'Continue anyway') {
      return false;
    }
  }

  return true;
}
