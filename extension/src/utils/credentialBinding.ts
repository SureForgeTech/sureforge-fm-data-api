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
