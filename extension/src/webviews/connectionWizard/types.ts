export interface CertificateState {
  pin?: { sha256: string; allowExpired: boolean };
  /** The older setting that skips every certificate check. Kept readable; replaced by a pin. */
  legacy: boolean;
}

export type ConnectionWizardTestPolicy = 'off' | 'warn' | 'block';

export interface ConnectionWizardPrefill {
  serverUrl: string;
  database: string;
  username?: string;
}

export interface ConnectionWizardOptions {
  /** Details from adk.json, available only when adding a profile in a trusted workspace. */
  prefill?: ConnectionWizardPrefill;
  /** One-shot continuation after credentials have been saved successfully. */
  afterSave?: { source: 'filemaker' | 'draft'; starter?: string; appId?: string; title?: string };
  /** Resolved at message time so settings updates flow live. */
  getTestPolicy?: () => ConnectionWizardTestPolicy;
}

export interface WizardFormData {
  name: string;
  authMode: 'direct' | 'proxy';
  serverUrl: string;
  database: string;
  apiBasePath: string;
  apiVersionPath: string;
  username?: string;
  password?: string;
  proxyEndpoint?: string;
  proxyApiKey?: string;
  /** Path to a PEM file of extra trusted CA certificates. Empty means none. */
  caBundlePath?: string;
}
