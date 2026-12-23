import * as vscode from 'vscode';
import type { ConnectionProfile } from '../../types/fm';
import { validateDatabaseName, validateServerUrl } from '../../utils/jsonValidate';
import { toUserErrorMessage } from '../../utils/errorUx';
import type { FMClient } from '../../services/fmClient';
import { SecretStore } from '../../services/secretStore';
import { FMClientError } from '../../services/errors';
import { reviewAndTrustCertificate } from '../../services/certificateTrust';
import { describeNetworkFailure } from '../../utils/networkErrors';
import { docsUrlForCode } from '../../utils/fileMakerCodes';
import type { WizardFormData } from './types';
import type { WizardContext } from './context';
import { confirmCredentialTargets, credentialBindingChanged, isKeylessProxy } from './credentials';
import {
  clearCertificateForChangedAddress,
  resolveTlsSettings,
  certificateAddress,
  sendCertificateState,
  trustDecisionGuard
} from './certificates';
import { profileSecretId } from '../../utils/credentialBinding';

export async function handleTestConnection(
  ctx: WizardContext,
  data: WizardFormData,
  requestId?: string | number,
  offeredTrust = false,
  // Taken before the first wait, and kept when the test runs again with a trusted certificate.
  targetVersion = ctx.targetVersion
): Promise<void> {
  const stillCurrent = trustDecisionGuard(ctx, data);
  const postTestMessage = (message: Record<string, unknown>) =>
    ctx.panel.webview.postMessage({
      ...message,
      ...(requestId === undefined ? {} : { requestId })
    });
  const postTestProgress = (phase: string) => postTestMessage({ type: 'testProgress', phase });
  const timeoutMs = vscode.workspace
    .getConfiguration('filemaker')
    .get<number>('requestTimeoutMs', 15_000);
  await postTestMessage({ type: 'testStarted', timeoutMs });

  // The test runs under a throwaway id with throwaway secrets, so it can never
  // read, overwrite or clear what is saved for a real profile.
  const testId = `test-connection-${crypto.randomUUID()}`;
  const memory = new Map<string, string>();
  const temporary = new SecretStore({
    get: async (key: string) => memory.get(key),
    store: async (key: string, value: string) => {
      memory.set(key, value);
    },
    delete: async (key: string) => {
      memory.delete(key);
    }
  });
  let client: FMClient | undefined;
  // Certificate and password rules belong to the connection that was open when this test began.
  const requireSameConnection = () => {
    if (ctx.targetVersion !== targetVersion) {
      throw new Error('Another connection was opened, so this test stopped.');
    }
  };

  try {
    const serverValidation = validateServerUrl(data.serverUrl, undefined, { defaultHttps: true });
    if (!serverValidation.ok) {
      await postTestMessage({
        type: 'testError',
        field: 'serverUrl',
        message: serverValidation.error
      });
      return;
    }
    data = { ...data, serverUrl: serverValidation.value! };
    const dbValidation = validateDatabaseName(data.database);
    if (!dbValidation.ok) {
      throw new Error(dbValidation.error ?? 'Invalid database name.');
    }
    const strippedFmp12 = dbValidation.value !== data.database.trim();
    data = { ...data, database: dbValidation.value! };

    let proxyEndpoint: string | undefined;
    if (data.authMode === 'proxy') {
      const proxyValidation = validateServerUrl(data.proxyEndpoint ?? '', 'Proxy endpoint');
      if (!proxyValidation.ok) {
        throw new Error(proxyValidation.error ?? 'Invalid proxy endpoint.');
      }
      proxyEndpoint = proxyValidation.value;
    }

    const target = data.authMode === 'proxy' ? proxyEndpoint : serverValidation.value;
    if (!(await confirmCredentialTargets(ctx, [target, serverValidation.value]))) {
      throw new Error('Test cancelled: you did not confirm the server address.');
    }

    requireSameConnection();
    await clearCertificateForChangedAddress(ctx, data);
    const tls = await resolveTlsSettings(ctx, data);
    requireSameConnection();
    if (!tls.ok) {
      throw new Error(tls.message);
    }

    const tempProfile: ConnectionProfile = {
      id: testId,
      name: data.name.trim(),
      authMode: data.authMode,
      serverUrl: serverValidation.value!,
      database: dbValidation.value!,
      apiBasePath: data.apiBasePath.trim(),
      apiVersionPath: data.apiVersionPath.trim()
    };
    Object.assign(tempProfile, tls.profileFields);

    await postTestProgress('Preparing credentials…');
    const typedSecret = data.authMode === 'direct' ? data.password : data.proxyApiKey;
    const bindingChanged = credentialBindingChanged(ctx, data);
    let secret = typedSecret && typedSecret.length > 0 ? typedSecret : undefined;
    if (!secret && ctx.editingProfile && !bindingChanged) {
      // Unchanged server and user: the saved secret may be used for the test.
      secret =
        data.authMode === 'direct'
          ? await ctx.secretStore.getPassword(profileSecretId(ctx.editingProfile))
          : await ctx.secretStore.getProxyApiKey(profileSecretId(ctx.editingProfile));
    }
    // A proxy may need no key, so only a direct sign-in or a changed connection must supply one.
    if (
      !secret &&
      (data.authMode === 'direct' || (bindingChanged && !(await isKeylessProxy(ctx, data))))
    ) {
      throw new Error(
        bindingChanged
          ? 'The server address, database, API path or user changed. Enter the password (or API key) again to test it.'
          : 'Enter a password to test the connection.'
      );
    }

    requireSameConnection();

    // The extension hands the wizard a lazy client wrapper whose methods answer asynchronously, so
    // this may be a promise; the real class returns the client directly.
    client = await Promise.resolve(ctx.fmClient.createIsolatedClient(temporary));
    if (data.authMode === 'direct') {
      tempProfile.username = data.username?.trim();
      await temporary.setPassword(testId, secret!);
    } else {
      tempProfile.proxyEndpoint = proxyEndpoint;
      if (secret) await temporary.setProxyApiKey(testId, secret);
    }

    // Test Connection is a ladder, so the message says which rung failed: reach the Data API
    // (TLS, name, port, a web page in the way), list the hosted databases, then sign in.
    let rung = 'sign-in';
    let hosted: string[] | undefined;
    let product = '';
    try {
      if (data.authMode === 'direct') {
        rung = 'server';
        await postTestProgress('Step 1 of 3: reaching the Data API (TLS and product info)…');
        const info = await client.getProductInfo(tempProfile);
        product = [info.name, info.version].filter(Boolean).join(' ');

        rung = 'databases';
        await postTestProgress('Step 2 of 3: listing the hosted databases…');
        hosted = await client.listHostedDatabases(tempProfile);
      }

      rung = 'sign-in';
      await postTestProgress(
        data.authMode === 'direct' ? 'Step 3 of 3: signing in…' : 'Opening session…'
      );
      // A test is the user asking for a sign-in, so it goes ahead even if automatic ones are paused.
      await client.createSession(tempProfile, { userInitiated: true });
    } catch (error) {
      throw explainTestFailure(error, rung, hosted);
    }

    // Sign-in already succeeded: probe what this privilege set can actually see before closing
    // the temporary session. A probe failure is reported as a note, never as a sign-in/TLS error.
    await postTestProgress('Checking layouts and scripts…');
    let layouts: string[] | undefined;
    let scripts: string[] | undefined;
    try {
      layouts = await client.listLayouts(tempProfile);
    } catch {
      layouts = undefined;
    }
    try {
      scripts = await client.listScripts(tempProfile);
    } catch {
      scripts = undefined;
    }

    await postTestProgress('Cleaning up…');
    await client.deleteSession(tempProfile);

    const privilegeNotes: string[] = [];
    if (!layouts) {
      privilegeNotes.push(
        "Signed in, but the layout list could not be read. Check the fmrest extended privilege and layout access on this account's privilege set in FileMaker."
      );
    } else if (layouts.length === 0) {
      privilegeNotes.push(
        "Signed in, but the Data API returned no layouts. Enable the fmrest extended privilege and layout access on this account's privilege set in FileMaker."
      );
    } else {
      const sample = layouts.slice(0, 3).join(', ');
      privilegeNotes.push(
        `${layouts.length} ${layouts.length === 1 ? 'layout' : 'layouts'} available (${sample}${layouts.length > 3 ? ', …' : ''}).`
      );
      if (scripts) {
        privilegeNotes.push(
          `${scripts.length} ${scripts.length === 1 ? 'script' : 'scripts'} available.`
        );
      }
    }

    const notes: string[] = [...privilegeNotes];
    if (
      hosted &&
      !hosted.some((name) => name.toLowerCase() === tempProfile.database.toLowerCase())
    ) {
      notes.push(
        `The server does not list a database called "${tempProfile.database}" (it lists: ${hosted.join(', ') || 'none'}), although sign-in worked.`
      );
    }
    await postTestMessage({
      type: 'testSuccess',
      message: [
        'Connection successful. Session opened and closed cleanly.',
        product ? `Server: ${product}.` : '',
        ...notes
      ]
        .filter(Boolean)
        .join(' '),
      database: tempProfile.database,
      ...(layouts ? { layoutCount: layouts.length } : {}),
      ...(strippedFmp12
        ? { databaseNotice: `Removed .fmp12: testing hosted database "${tempProfile.database}".` }
        : {})
    });
  } catch (error) {
    // A certificate problem is the one failure the user can sensibly decide on here: offer to
    // review the certificate and, if they accept it, run the test again with it trusted.
    const networkCode = error instanceof FMClientError ? error.networkCode : undefined;
    if (!offeredTrust && networkCode && describeNetworkFailure(networkCode)?.trustable) {
      const decision = await reviewAndTrustCertificate(
        {
          name: data.name || 'this connection',
          authMode: data.authMode,
          serverUrl: data.serverUrl,
          proxyEndpoint: data.proxyEndpoint
        },
        { networkCode, previousSha256: ctx.certState.pin?.sha256 }
      );
      if (decision && stillCurrent()) {
        ctx.certificateTarget = certificateAddress(data);
        ctx.certState = {
          pin: { sha256: decision.sha256, allowExpired: decision.allowExpired },
          legacy: false
        };
        await sendCertificateState(ctx, requestId);
        await handleTestConnection(ctx, data, requestId, true, targetVersion);
        return;
      }
    }
    await postTestMessage({
      type: 'testError',
      message: toUserErrorMessage(error, 'Connection test failed.'),
      // Shown as a button with the error, so a declined or dismissed dialog can be reopened.
      trust:
        networkCode && describeNetworkFailure(networkCode)?.trustable
          ? networkCode === 'FM_CERT_PIN_MISMATCH' || networkCode === 'FM_CERT_PIN_EXPIRED'
            ? 'retrust'
            : 'trust'
          : undefined
    });
  } finally {
    memory.clear();
    // The isolated client and all temporary tokens die with this test.
    client?.forgetProfile(testId);
  }
}

/** Says which rung of the Test Connection ladder failed, and lists the hosted databases when the name looks wrong. */
function explainTestFailure(error: unknown, rung: string, hosted: string[] | undefined): unknown {
  if (!(error instanceof FMClientError)) {
    return error;
  }
  const where =
    rung === 'server'
      ? 'Could not reach the Data API'
      : rung === 'databases'
        ? 'Could not list the hosted databases'
        : 'Reached the server, but sign-in failed';
  const listing =
    rung === 'sign-in' && error.fmCategory === 'config' && hosted && hosted.length > 0
      ? ` The server lists these databases: ${hosted.join(', ')}.`
      : '';
  return new FMClientError(`${where}: ${error.message}${listing}`, {
    status: error.status,
    code: error.code,
    networkCode: error.networkCode,
    fmCategory: error.fmCategory,
    // The troubleshooting section for the FileMaker code, so the report links to what explains it.
    docsUrl: docsUrlForCode(error.code ?? ''),
    kind: error.kind,
    isRetryable: error.isRetryable,
    details: error.details
  });
}
