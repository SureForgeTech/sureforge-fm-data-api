import type { ConnectionProfile } from '../../types/fm';
import { validateAccountName, validateServerUrl } from '../../utils/jsonValidate';
import { toUserErrorMessage } from '../../utils/errorUx';
import { FMClientError } from '../../services/errors';
import type { FMClient } from '../../services/fmClient';
import { SecretStore } from '../../services/secretStore';
import { reviewAndTrustCertificate } from '../../services/certificateTrust';
import { describeNetworkFailure } from '../../utils/networkErrors';
import { profileSecretId } from '../../utils/credentialBinding';
import type { WizardContext } from './context';
import type { WizardFormData } from './types';
import { confirmCredentialTargets, credentialBindingChanged } from './credentials';
import {
  certificateAddress,
  clearCertificateForChangedAddress,
  resolveTlsSettings,
  sendCertificateState,
  trustDecisionGuard
} from './certificates';

/**
 * "Find my files": asks the server which hosted files the account can see, so nobody has to know
 * the exact file name before connecting. Nothing is saved and no FileMaker session is opened.
 */
export async function handleFindFiles(
  ctx: WizardContext,
  data: WizardFormData,
  requestId?: string,
  offeredTrust = false,
  // Taken before the first wait, and kept when the search runs again with a trusted certificate.
  stillCurrent = trustDecisionGuard(ctx, data)
): Promise<void> {
  const reply = (message: Record<string, unknown>) =>
    ctx.panel.webview.postMessage({ ...message, requestId });
  const refuse = (message: string, field?: string) =>
    reply({ type: 'filesError', message, ...(field ? { field } : {}) });

  if (data.authMode !== 'direct') {
    await refuse('Files can be listed only for a direct connection. Type the file name instead.');
    return;
  }
  const server = validateServerUrl(data.serverUrl, undefined, { defaultHttps: true });
  if (!server.ok) {
    await refuse(server.error ?? 'Enter the address of your FileMaker Server.', 'serverUrl');
    return;
  }
  const account = validateAccountName(data.username ?? '');
  if (!account.ok) {
    await refuse(account.error ?? 'Invalid username.', 'username');
    return;
  }
  data = { ...data, serverUrl: server.value! };

  // Certificate and password rules belong to the connection and address this search began with.
  // `stillCurrent` is asked without waiting, so nothing can change between its answer and its use.
  const outOfDate = async () => {
    await refuse('Another connection was opened or the address changed, so this search stopped.');
  };
  const testId = `find-files-${crypto.randomUUID()}`;
  let client: FMClient | undefined;
  try {
    if (!(await confirmCredentialTargets(ctx, [server.value]))) {
      await refuse('Cancelled: you did not confirm the server address.');
      return;
    }
    if (!stillCurrent()) return await outOfDate();
    await clearCertificateForChangedAddress(ctx, data);
    const tls = await resolveTlsSettings(ctx, data);
    if (!stillCurrent()) return await outOfDate();
    if (!tls.ok) {
      await refuse(tls.message);
      return;
    }

    const editing = ctx.editingProfile;
    // Choosing another file is the point of this list, so only the server, path and account decide
    // whether the saved password still belongs to this address.
    const mayUseSaved =
      editing && !credentialBindingChanged(ctx, { ...data, database: editing.database });
    // Read only when the server asks for a sign-in, so a password that was cleared or replaced
    // while the first request was pending is not sent.
    const signIn = async () => {
      if (!account.value || !stillCurrent()) return undefined;
      const password =
        data.password ||
        (mayUseSaved ? await ctx.secretStore.getPassword(profileSecretId(editing)) : undefined);
      return password ? { username: account.value, password } : undefined;
    };

    const profile: ConnectionProfile = {
      id: testId,
      name: data.name.trim(),
      authMode: 'direct',
      serverUrl: server.value!,
      database: '',
      apiBasePath: data.apiBasePath.trim(),
      apiVersionPath: data.apiVersionPath.trim(),
      ...tls.profileFields
    };
    client = await Promise.resolve(
      ctx.fmClient.createIsolatedClient(
        // The list never opens a session, so this client gets no stored secret at all.
        new SecretStore({
          get: async () => undefined,
          store: async () => undefined,
          delete: async () => undefined
        })
      )
    );
    const files = await client.listHostedDatabases(profile, undefined, signIn);
    if (!stillCurrent()) return await outOfDate();
    if (!files) {
      await refuse(
        'This server shows its files only after you sign in. Enter your account name and password, then try again.',
        account.value ? 'password' : 'username'
      );
      return;
    }
    await reply({
      type: 'filesFound',
      files: [...new Set(files)].sort((a, b) => a.localeCompare(b))
    });
  } catch (error) {
    const networkCode = error instanceof FMClientError ? error.networkCode : undefined;
    const trustable = Boolean(networkCode && describeNetworkFailure(networkCode)?.trustable);
    if (!offeredTrust && trustable) {
      const decision = await reviewAndTrustCertificate(
        { name: data.name || 'this connection', authMode: 'direct', serverUrl: data.serverUrl },
        { networkCode, previousSha256: ctx.certState.pin?.sha256 }
      );
      // Another connection or address may have been entered in this page while the certificate was reviewed.
      if (decision && stillCurrent()) {
        ctx.certificateTarget = certificateAddress(data);
        ctx.certState = {
          pin: { sha256: decision.sha256, allowExpired: decision.allowExpired },
          legacy: false
        };
        await sendCertificateState(ctx);
        await handleFindFiles(ctx, data, requestId, true, stillCurrent);
        return;
      }
    }
    await reply({
      type: 'filesError',
      message: toUserErrorMessage(error, 'The files on this server could not be listed.'),
      ...(trustable
        ? {
            trust:
              networkCode === 'FM_CERT_PIN_MISMATCH' || networkCode === 'FM_CERT_PIN_EXPIRED'
                ? 'retrust'
                : 'trust'
          }
        : {})
    });
  } finally {
    client?.forgetProfile(testId);
  }
}
