import axios, { type AxiosInstance } from 'axios';
import type { ConnectionProfile } from '../types/fm';
import { profileSecretId } from '../utils/credentialBinding';
import { FMClientError } from './errors';
import { FMClient } from './fmClient';
import { requestNoAuthResponse } from './fmClient/transport';
import { SecretStore } from './secretStore';
import { parseDataApiEnvelope } from './responseGuard';

const SIGN_IN_AGAIN = 'Sign in again with a fresh Claris ID token.';
const SESSION_MAX_AGE_MS = 60 * 60 * 1000;
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

interface ClarisIdAdapterOptions {
  /** Internal opt-in; never sourced from a workspace or an imported profile. */
  enabled?: boolean;
  /** Allows a mock transport without changing the approved profile destination. */
  httpClient?: AxiosInstance;
  timeoutMs?: number;
}

/** An opt-in smoke client bound to one direct Cloud profile for the lifetime of the instance. */
export class ClarisIdAdapter {
  private readonly profile: ConnectionProfile;
  private readonly httpClient: AxiosInstance;
  private readonly client: FMClient;
  private readonly secrets: SecretStore;
  private readonly timeoutMs: number;
  private expiresAt = 0;
  private pending = Promise.resolve();

  public constructor(profile: ConnectionProfile, options: ClarisIdAdapterOptions = {}) {
    if (options.enabled !== true) throw new FMClientError('Claris ID validation is disabled.');
    this.profile = cloudTarget(profile);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.httpClient = options.httpClient ?? axios.create({ proxy: false });

    // Use the existing credentials interface in memory. Neither token is saved to a wizard
    // profile, workspace settings, or the user's persistent SecretStorage.
    const memory = new Map<string, string>();
    this.secrets = new SecretStore({
      get: async (key) => memory.get(key),
      store: async (key, value) => {
        memory.set(key, value);
      },
      delete: async (key) => {
        memory.delete(key);
      }
    });
    this.client = new FMClient(
      this.secrets,
      silentLogger,
      this.timeoutMs,
      this.httpClient,
      undefined,
      undefined,
      undefined,
      { explicitSignInOnly: true, refreshLeadMs: 0 }
    );
  }

  public signIn(fmid: string): Promise<void> {
    return this.serialize(async () => {
      if (fmid.length > 16_384 || fmid.trim() !== fmid || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(fmid)) {
        throw new FMClientError('Enter a valid Claris ID token.', { kind: 'auth' });
      }
      const started = Date.now();
      const token = await this.exchange(fmid);
      const secretId = profileSecretId(this.profile);
      if ((await this.secrets.getSessionToken(secretId)) !== token) {
        await this.client.deleteSession(this.profile);
        await this.secrets.setSessionToken(secretId, token);
      }
      this.client.invalidateProfileCache(this.profile.id);
      this.expiresAt = started + SESSION_MAX_AGE_MS;
    });
  }

  public listLayouts(): Promise<string[]> {
    return this.read(() => this.client.listLayouts(this.profile));
  }

  public getRecord(layout: string, recordId: string) {
    return this.read(() => this.client.getRecord(this.profile, layout, recordId));
  }

  public signOut(): Promise<void> {
    return this.serialize(async () => {
      this.expiresAt = 0;
      await this.client.deleteSession(this.profile, { requireConfirmation: true });
    });
  }

  private async exchange(fmid: string): Promise<string> {
    try {
      const response = await requestNoAuthResponse(
        { httpClient: this.httpClient, timeoutMs: this.timeoutMs },
        this.profile,
        {
          method: 'POST',
          path: '/sessions',
          headers: { Authorization: `FMID ${fmid}` },
          data: {}
        }
      );
      const envelope = parseDataApiEnvelope(response);
      const token = Object.entries(response.headers).find(
        ([name]) => name.toLowerCase() === 'x-fm-data-access-token'
      )?.[1];
      if (
        String(envelope.messages[0]?.code) !== '0' ||
        typeof token !== 'string' ||
        token.length > 4096 ||
        token.trim() !== token ||
        !/^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/.test(token) ||
        token === fmid
      ) {
        throw new FMClientError('Invalid session response.');
      }
      return token;
    } catch (error) {
      // Never surface the upstream body, response headers or Axios request config for this exchange.
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      throw new FMClientError(
        status === 401 || status === 403
          ? SIGN_IN_AGAIN
          : 'FileMaker Cloud could not open a session. Check the Cloud profile and Data API access.',
        { status, kind: status === 401 || status === 403 ? 'auth' : 'server' }
      );
    }
  }

  private read<T>(read: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      if (Date.now() >= this.expiresAt) {
        await this.client.deleteSession(this.profile);
        throw new FMClientError(SIGN_IN_AGAIN, { kind: 'auth' });
      }
      try {
        return await read();
      } catch (error) {
        if (
          (error instanceof FMClientError && error.status === 401) ||
          !(await this.secrets.getSessionToken(profileSecretId(this.profile)))
        ) {
          this.expiresAt = 0;
          this.client.invalidateProfileCache(this.profile.id);
          throw new FMClientError(SIGN_IN_AGAIN, { kind: 'auth' });
        }
        throw new FMClientError(
          'FileMaker Cloud could not complete the read. Check Data API access.'
        );
      }
    });
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.pending.then(run);
    this.pending = result.then(
      () => {},
      () => {}
    );
    return result;
  }
}

function cloudTarget(profile: ConnectionProfile): ConnectionProfile {
  const url = URL.canParse(profile.serverUrl) ? new URL(profile.serverUrl) : undefined;
  const version = profile.apiVersionPath ?? 'vLatest';
  if (
    !url ||
    profile.authMode !== 'direct' ||
    url.protocol !== 'https:' ||
    !url.hostname.endsWith('.filemaker-cloud.com') ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    (profile.apiBasePath !== undefined && profile.apiBasePath !== '/fmi/data') ||
    !['v1', 'v2', 'vLatest'].includes(version) ||
    !profile.database ||
    profile.database === '.' ||
    profile.database === '..'
  ) {
    throw new FMClientError(
      'Use a direct FileMaker Cloud HTTPS profile with the standard Data API path.'
    );
  }
  // Read only destination fields. Never inherit a custom proxy, CA, or certificate override.
  return {
    id: profile.id,
    name: profile.name,
    database: profile.database,
    serverUrl: url.origin,
    apiVersionPath: version,
    authMode: 'direct'
  };
}
