import * as vscode from 'vscode';
import { once } from 'node:events';
import type { ConnectionProfile } from '../../types/fm';
import {
  addDefaultHttpsScheme,
  validateAccountName,
  validateDatabaseName,
  validateServerUrl
} from '../../utils/jsonValidate';
import { displayText } from '../../ai/aiText';
import { notificationText, toUserErrorMessage, toUserErrorReason } from '../../utils/errorUx';
import type { WizardFormData } from './types';
import type { WizardContext } from './context';
import {
  confirmCredentialTargets,
  credentialBindingChanged,
  dataTargetChanged,
  isKeylessProxy
} from './credentials';
import {
  certificateAddress,
  clearCertificateForChangedAddress,
  resolveTlsSettings
} from './certificates';
import { sendLoadProfile } from './profiles';
import { credentialBinding, profileSecretId } from '../../utils/credentialBinding';

/**
 * After Connect the form still edits the connection it saved. Another file or server
 * would silently replace that connection, so the person chooses.
 */
export async function handleConnect(ctx: WizardContext, data: WizardFormData): Promise<void> {
  const { editingProfile: previous, targetVersion } = ctx;
  const wanted = validateDatabaseName(data.database).value;
  const sameFile = wanted?.toLowerCase() === previous?.database.trim().toLowerCase();
  if (
    !previous ||
    !wanted ||
    (sameFile && certificateAddress(data) === certificateAddress(previous))
  ) {
    return handleSave(ctx, data, true);
  }
  const add = 'Add New Connection';
  const change = 'Change This Connection';
  const choice = await vscode.window.showWarningMessage(
    `Keep the connection ${notificationText(previous.name)}?`,
    {
      modal: true,
      detail: `It opens ${displayText(previous.database)} on ${displayText(previous.serverUrl)}. You chose ${displayText(wanted)} on ${displayText(data.serverUrl)}. Add a new connection to keep both, or change this one.`
    },
    add,
    change
  );
  if (ctx.disposed) return;
  if (ctx.targetVersion !== targetVersion || ctx.editingProfile !== previous) {
    await ctx.panel.webview.postMessage({
      type: 'saveError',
      message: 'The connection form changed before saving. Review the current form and try again.'
    });
    return;
  }
  if (choice === add) {
    ctx.editingProfile = undefined;
    ctx.panel.title = 'Add Connection Profile';
    // The old name would leave two connections that look the same.
    let name = data.name;
    if (name.trim() === previous.name.trim()) {
      const server = addDefaultHttpsScheme(data.serverUrl);
      const taken = ctx.profileStore.listProfilesSync().map((profile) => profile.name.trim());
      name =
        [previous.name.trim(), ...taken].includes(wanted) && URL.canParse(server)
          ? `${wanted} on ${new URL(server).host}`
          : wanted;
    }
    // The save starts first: it notes which connection it is for before anything else can happen.
    const saving = handleSave(ctx, { ...data, name }, true);
    // The page shows the name too, so the next save does not bring the old one back.
    await Promise.all([saving, ctx.panel.webview.postMessage({ type: 'nameChosen', name })]);
    return;
  }
  if (choice === change) return handleSave(ctx, data, true);
  await ctx.panel.webview.postMessage({
    type: 'saveError',
    message: `Not connected. The connection ${notificationText(previous.name)} is unchanged.`
  });
}

export async function handleSave(
  ctx: WizardContext,
  data: WizardFormData,
  connect = false
): Promise<void> {
  const targetVersion = ctx.targetVersion;
  const previousProfile = ctx.editingProfile;
  const name = data.name.trim();
  const isCurrentTarget = () => ctx.targetVersion === targetVersion;
  const canReply = () => !ctx.disposed && isCurrentTarget();
  const isEditingProfile = (profile: ConnectionProfile) => ctx.editingProfile?.id === profile.id;
  const formChanged =
    'The connection form changed before saving. Review the current form and save again.';
  if (previousProfile && ctx.savingProfileIds.has(previousProfile.id)) {
    await ctx.panel.webview.postMessage({
      type: 'saveError',
      message: 'This connection is still saving. Wait for it to finish, then review the form.'
    });
    return;
  }
  if (previousProfile) ctx.savingProfileIds.add(previousProfile.id);

  let retargetedProfileSaved = false;
  let retargetStarted = false;
  let attemptedProfile: ConnectionProfile | undefined;
  let savedProfile: ConnectionProfile | undefined;
  let saveError: string | undefined;
  let staleProfile: 'changed' | 'removed' | undefined;
  const readStoredProfile = (id: string) =>
    ctx.profileStore.listProfilesSync().find((profile) => profile.id === id);
  const readMatchingProfile = (previous: ConnectionProfile): ConnectionProfile | undefined => {
    const stored = readStoredProfile(previous.id);
    if (
      stored &&
      credentialBinding(stored) === credentialBinding(previous) &&
      profileSecretId(stored) === profileSecretId(previous) &&
      JSON.stringify(stored.retiredCredentialScopes ?? []) ===
        JSON.stringify(previous.retiredCredentialScopes ?? []) &&
      stored.caBundlePath === previous.caBundlePath &&
      stored.pinnedCertSha256 === previous.pinnedCertSha256 &&
      Boolean(stored.pinnedCertAllowExpired) === Boolean(previous.pinnedCertAllowExpired) &&
      Boolean(stored.allowSelfSigned) === Boolean(previous.allowSelfSigned)
    ) {
      return stored;
    }
    staleProfile = stored ? 'changed' : 'removed';
    saveError = stored
      ? 'This connection changed since the form was opened. The latest details are now shown. Make your change again.'
      : 'This connection was removed while the form was open. Open another connection or add a new one.';
    return undefined;
  };
  try {
    const serverValidation = validateServerUrl(data.serverUrl, undefined, { defaultHttps: true });
    if (!serverValidation.ok) {
      await ctx.panel.webview.postMessage({
        type: 'saveError',
        field: 'serverUrl',
        message: serverValidation.error
      });
      return;
    }

    data = { ...data, serverUrl: serverValidation.value! };
    const dbValidation = validateDatabaseName(data.database);
    if (!dbValidation.ok) {
      await ctx.panel.webview.postMessage({
        type: 'saveError',
        message: dbValidation.error ?? 'Invalid database name.'
      });
      return;
    }
    const strippedFmp12 = dbValidation.value !== data.database.trim();
    data = { ...data, database: dbValidation.value! };

    // The account name travels in a Basic authentication header, so a colon in it would change
    // the password the server reads. Only a direct profile sends one.
    let accountName: string | undefined;
    if (data.authMode === 'direct') {
      const accountValidation = validateAccountName(data.username ?? '');
      if (!accountValidation.ok) {
        await ctx.panel.webview.postMessage({
          type: 'saveError',
          message: accountValidation.error ?? 'Invalid username.'
        });
        return;
      }
      accountName = accountValidation.value;
    }

    let proxyEndpoint: string | undefined;
    if (data.authMode === 'proxy') {
      const proxyValidation = validateServerUrl(data.proxyEndpoint ?? '', 'Proxy endpoint');
      if (!proxyValidation.ok) {
        await ctx.panel.webview.postMessage({
          type: 'saveError',
          message: proxyValidation.error ?? 'Invalid proxy endpoint.'
        });
        return;
      }
      proxyEndpoint = proxyValidation.value;
    }

    // In proxy mode the key goes to the proxy, which then talks to serverUrl: check both.
    const target = data.authMode === 'proxy' ? proxyEndpoint : serverValidation.value;
    const confirmed = await confirmCredentialTargets(ctx, [target, serverValidation.value]);
    if (!isCurrentTarget()) throw new Error(formChanged);
    if (!confirmed) {
      await ctx.panel.webview.postMessage({
        type: 'saveError',
        message: 'Not saved: you did not confirm the server address.'
      });
      return;
    }

    await clearCertificateForChangedAddress(ctx, data);
    const tls = await resolveTlsSettings(ctx, data);
    if (!isCurrentTarget()) throw new Error(formChanged);
    const storedProfile = previousProfile && readMatchingProfile(previousProfile);
    if (previousProfile && !storedProfile) return;
    if (!tls.ok) {
      await ctx.panel.webview.postMessage({ type: 'saveError', message: tls.message });
      return;
    }

    const typedSecret = data.authMode === 'direct' ? data.password : data.proxyApiKey;
    const bindingChanged = credentialBindingChanged(ctx, data);
    const mustRetype = bindingChanged && !typedSecret && !(await isKeylessProxy(ctx, data));
    if (!isCurrentTarget()) throw new Error(formChanged);
    if (mustRetype) {
      await ctx.panel.webview.postMessage({
        type: 'saveError',
        message:
          data.authMode === 'direct'
            ? 'The server address, database, API path or user name changed. Enter the password again so the saved one is not sent to a different server.'
            : 'The proxy address, server, database or API path changed. Enter the proxy API key again so the saved one is not sent to a different server.'
      });
      return;
    }

    const profile: ConnectionProfile = {
      id: previousProfile?.id ?? crypto.randomUUID(),
      credentialScope: bindingChanged ? crypto.randomUUID() : previousProfile?.credentialScope,
      retiredCredentialScopes:
        bindingChanged && previousProfile
          ? [
              ...new Set([
                ...(previousProfile.retiredCredentialScopes ?? []),
                previousProfile.credentialScope ?? ''
              ])
            ]
          : previousProfile?.retiredCredentialScopes,
      name,
      authMode: data.authMode,
      serverUrl: serverValidation.value!,
      database: dbValidation.value!,
      apiBasePath: data.apiBasePath.trim(),
      apiVersionPath: data.apiVersionPath.trim()
    };
    Object.assign(profile, tls.profileFields);
    // AI access is set outside the wizard. Keep the current choice when the destination is unchanged.
    if (storedProfile?.aiAccess && !bindingChanged && !dataTargetChanged(storedProfile, profile)) {
      profile.aiAccess = storedProfile.aiAccess;
    }

    if (data.authMode === 'direct') {
      profile.username = accountName;
    } else {
      profile.proxyEndpoint = proxyEndpoint;
    }

    if (bindingChanged && previousProfile) {
      // Clear old credentials before changing their destination. If clearing or the new
      // credential save fails, the old credential can never be paired with the new profile.
      const signal = AbortSignal.timeout(3000);
      await Promise.race([
        ctx.fmClient.deleteSession(previousProfile, { signal }).catch(() => {}),
        once(signal, 'abort')
      ]);
      if (!readMatchingProfile(previousProfile)) return;
      retargetStarted = true;
      await ctx.secretStore.clearProfileSecretsForRetarget(
        profileSecretId(previousProfile),
        credentialBinding(profile)
      );
    }

    attemptedProfile = profile;
    if (!previousProfile) ctx.savingProfileIds.add(profile.id);
    await ctx.profileStore.upsertProfile(profile);
    savedProfile = profile;
    retargetedProfileSaved = bindingChanged;
    if (isCurrentTarget() || isEditingProfile(profile)) ctx.editingProfile = profile;
    // New credentials deserve a fresh start: end any pause on automatic sign-ins.
    ctx.fmClient.clearAuthPause?.(profile.id);
    // A changed account or server may see different layouts and fields: drop what was cached.
    ctx.fmClient.invalidateProfileCache?.(profile.id);

    if (typedSecret) {
      try {
        if (data.authMode === 'direct') {
          await ctx.secretStore.setPassword(
            profileSecretId(profile),
            typedSecret,
            credentialBinding(profile)
          );
        } else {
          await ctx.secretStore.setProxyApiKey(
            profileSecretId(profile),
            typedSecret,
            credentialBinding(profile)
          );
        }
      } catch (error) {
        const credential = data.authMode === 'direct' ? 'password' : 'proxy API key';
        const reason = toUserErrorReason(error, (message) =>
          message.replaceAll(typedSecret, '***')
        );
        saveError = `The connection was saved, but its ${credential} could not be stored: ${reason}`;
        if (canReply()) {
          await ctx.panel.webview.postMessage({ type: 'saveError', message: saveError });
        } else if (ctx.disposed || !isEditingProfile(profile)) {
          void vscode.window.showErrorMessage(
            `The connection ${notificationText(name)} was saved, but its ${credential} could not be stored. Open it and enter the ${credential} again.`
          );
        }
        return;
      }
    }
    if (!bindingChanged) {
      if (data.authMode === 'direct')
        await ctx.secretStore.deleteProxyApiKey(profileSecretId(profile));
      else await ctx.secretStore.deletePassword(profileSecretId(profile));
    }

    if (!canReply()) return;
    await ctx.panel.webview.postMessage({
      type: 'saveSuccess',
      message: `Profile "${profile.name}" saved.`,
      database: profile.database,
      // The page keeps showing that it is connecting only when a connection follows.
      ...(connect && !ctx.options.afterSave ? { connecting: true } : {}),
      ...(strippedFmp12
        ? { databaseNotice: `Removed .fmp12: the hosted database name is "${profile.database}".` }
        : {})
    });

    if (!canReply()) return;
    if (ctx.options.afterSave) {
      const continuation = ctx.options.afterSave;
      ctx.options.afterSave = undefined;
      await vscode.commands.executeCommand('filemakerDataApiTools.createFmWebApp', {
        source: continuation.source,
        changeSource: true,
        ...(continuation.starter ? { starter: continuation.starter } : {}),
        ...(continuation.appId ? { appId: continuation.appId } : {}),
        ...(continuation.title ? { title: continuation.title } : {})
      });
      return;
    }

    // "Connect" in the wizard is one click: the person already asked for the session.
    if (connect) {
      const connected = await vscode.commands.executeCommand<boolean | undefined>(
        'filemakerDataApiTools.connect',
        { profileId: profile.id, fromWizard: true }
      );
      if (canReply()) {
        await ctx.panel.webview.postMessage(
          connected === true
            ? { type: 'connected', name: profile.name }
            : {
                type: 'connectFailed',
                message: `"${profile.name}" was saved, but the connection did not open. Choose Connect to try again.`
              }
        );
      }
      return;
    }

    // Close the gap between "saved" and "connected": the natural next step
    // after creating a profile is to open a session, but until now the user
    // had to discover and run FileMaker: Connect themselves. Offer it inline
    // as a native toast action so first-run onboarding flows straight through.
    void offerConnect(ctx, profile, !previousProfile);
  } catch (error) {
    if (retargetStarted && !retargetedProfileSaved && previousProfile) {
      try {
        const persisted = await ctx.profileStore.getProfile(previousProfile.id);
        if (
          persisted &&
          profileSecretId(persisted) === profileSecretId(previousProfile) &&
          credentialBinding(persisted) === credentialBinding(previousProfile)
        ) {
          // Storage may reject after committing. Restore only if the old profile is still saved.
          ctx.secretStore.restoreProfileBinding(
            profileSecretId(persisted),
            credentialBinding(persisted)
          );
        } else if (
          persisted &&
          attemptedProfile &&
          profileSecretId(persisted) === profileSecretId(attemptedProfile) &&
          credentialBinding(persisted) === credentialBinding(attemptedProfile)
        ) {
          savedProfile = persisted;
          if (isCurrentTarget()) ctx.editingProfile = persisted;
          retargetedProfileSaved = true;
        }
      } catch {
        // An unreadable profile store cannot prove which target is saved; keep the block.
      }
    }
    saveError = retargetedProfileSaved
      ? 'The new address was saved, but its credential was not. Enter the password or proxy API key again before connecting.'
      : toUserErrorMessage(error, 'Failed to save profile.');
    const failedProfile = previousProfile ?? attemptedProfile;
    if (canReply()) {
      await ctx.panel.webview.postMessage({ type: 'saveError', message: saveError });
    } else if (ctx.disposed || !failedProfile || !isEditingProfile(failedProfile)) {
      void vscode.window.showErrorMessage(
        `Could not finish saving the connection ${notificationText(name)}. Check the connection list before trying again.`
      );
    }
  } finally {
    const profileToReload = previousProfile ?? attemptedProfile;
    if (profileToReload) ctx.savingProfileIds.delete(profileToReload.id);
    // A reopened form needs to leave the saving state even when the save did not finish.
    let reloaded = false;
    if (
      !ctx.disposed &&
      profileToReload &&
      isEditingProfile(profileToReload) &&
      (staleProfile || !isCurrentTarget())
    ) {
      const stored = readStoredProfile(profileToReload.id);
      ctx.editingProfile = stored;
      ctx.panel.title = stored ? `Edit Profile — ${stored.name}` : 'Add Connection Profile';
      reloaded = await sendLoadProfile(ctx, {
        refreshAfterSave: !staleProfile && Boolean(savedProfile),
        preserveDraft: !staleProfile && !savedProfile && Boolean(saveError),
        saveError
      });
    }
    if (staleProfile && !reloaded && previousProfile) {
      const connection = notificationText(previousProfile.name);
      void vscode.window.showErrorMessage(
        staleProfile === 'changed'
          ? `Could not save the connection ${connection} because it changed while the form was open. Reopen the connection and try again.`
          : `Could not save the connection ${connection} because it was removed. Open another connection or add a new one.`
      );
    }
  }
}

/**
 * Surface a "Connect Now" toast after a save so the user can open a session
 * without hunting for the command. The connect command resolves the profile
 * from the `{ profileId }` arg, so we hand it the freshly-saved id directly.
 * Failures here are non-fatal — the profile is already persisted and the user
 * can connect later from the sidebar or Command Palette.
 */
async function offerConnect(
  ctx: WizardContext,
  profile: ConnectionProfile,
  isNewProfile: boolean
): Promise<void> {
  try {
    const prompt = isNewProfile
      ? `Profile "${profile.name}" saved. Connect now to start a session?`
      : `Profile "${profile.name}" updated. Reconnect now?`;
    const choice = await vscode.window.showInformationMessage(prompt, 'Connect Now');
    if (choice === 'Connect Now') {
      await vscode.commands.executeCommand('filemakerDataApiTools.connect', {
        profileId: profile.id
      });
    }
  } catch (error) {
    ctx.logger.warn('Failed to offer post-save connect.', { error });
  }
}
