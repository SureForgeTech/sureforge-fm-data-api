import type { ConnectionProfile } from '../types/fm';

function address(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

/** Identifies the destination to which a saved credential may be sent. */
export function credentialBinding(profile: ConnectionProfile): string {
  return JSON.stringify([
    profile.authMode,
    address(profile.authMode === 'proxy' ? profile.proxyEndpoint : profile.serverUrl),
    address(profile.serverUrl),
    profile.authMode === 'direct' ? (profile.username ?? '').trim() : '',
    profile.database.trim(),
    profile.apiBasePath?.trim() ?? '/fmi/data',
    profile.apiVersionPath?.trim() ?? 'vLatest'
  ]);
}

/** A retargeted profile uses new SecretStorage keys even if an older window is still writing. */
export function profileSecretId(profile: ConnectionProfile): string {
  if (
    profile.credentialScope &&
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(profile.credentialScope)
  ) {
    throw new Error('Invalid credential scope for this connection profile.');
  }
  return profile.credentialScope ? `${profile.id}.${profile.credentialScope}` : profile.id;
}

export function allProfileSecretIds(profile: ConnectionProfile): string[] {
  return [
    ...new Set([
      profileSecretId(profile),
      ...(profile.retiredCredentialScopes ?? []).map((scope) =>
        profileSecretId({ ...profile, credentialScope: scope || undefined })
      )
    ])
  ];
}
