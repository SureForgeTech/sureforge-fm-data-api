// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// Shared by Next and the private preview server, which runs directly in Node.
// Self-contained on purpose: next.config.ts loads this before Next transpiles @fmweb/shared.
import path from 'node:path';

export const protectiveHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'"
};

export const MAX_EMBEDDING_BYTES = 65536;
const MAX_ORIGIN_LENGTH = 256;
const MAX_EMBEDDED_INTAKES = 50;
const MAX_ORIGINS_PER_INTAKE = 20;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const INTAKE_ID = /^[a-z][a-z0-9_-]{0,63}$/;

/**
 * Rebuild one exact parent origin from configuration with the URL parser. Wildcards,
 * credentials, paths, queries and fragments are refused; plain HTTP is accepted only for
 * loopback fixtures when the test harness explicitly enables it. Returns undefined if invalid.
 */
export function normalizeFrameAncestor(value, options = {}) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ORIGIN_LENGTH) return undefined;
  if (value.trim() !== value || value.includes('*')) return undefined;
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return undefined;
  if (url.protocol === 'https:') return url.origin;
  if (options.allowLoopbackHttp === true && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) {
    return url.origin;
  }
  return undefined;
}

/** Publisher-owned intake-embeddings.json path (defaults beside portal.meta.json). */
export function intakeEmbeddingsFile(environment = process.env) {
  const configured = environment.FMWEB_INTAKE_EMBEDDINGS_FILE?.trim();
  return configured || path.resolve(process.cwd(), '..', 'intake-embeddings.json');
}

/** The single Content-Security-Policy value for an opted-in public intake document. */
export function frameAncestorsCsp(origins) {
  return `frame-ancestors ${origins.join(' ')}`;
}

/**
 * Validate intake-embeddings.json without deriving anything from request headers. Any invalid
 * entry rejects the whole file so the caller falls back to frame-ancestors 'none'.
 */
export function parseIntakeEmbeddingConfig(text, options = {}) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > MAX_EMBEDDING_BYTES) {
    return { ok: false };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const keys = Object.keys(raw);
  if (keys.length !== 2 || raw.version !== 1 || !keys.includes('intakes')) return { ok: false };
  const intakes = raw.intakes;
  if (!intakes || typeof intakes !== 'object' || Array.isArray(intakes)) return { ok: false };
  const ids = Object.keys(intakes);
  if (ids.length > MAX_EMBEDDED_INTAKES) return { ok: false };
  // Null prototype: an intake id is only ever an own configured key, never Object.prototype.constructor.
  const normalized = Object.create(null);
  for (const id of ids) {
    if (!INTAKE_ID.test(id)) return { ok: false };
    const entry = intakes[id];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false };
    const entryKeys = Object.keys(entry);
    if (entryKeys.length !== 1 || entryKeys[0] !== 'frameAncestors') return { ok: false };
    const origins = entry.frameAncestors;
    if (!Array.isArray(origins) || origins.length === 0 || origins.length > MAX_ORIGINS_PER_INTAKE) {
      return { ok: false };
    }
    const seen = new Set();
    const list = [];
    for (const origin of origins) {
      const canonical = normalizeFrameAncestor(origin, options);
      if (!canonical || seen.has(canonical)) return { ok: false };
      seen.add(canonical);
      list.push(canonical);
    }
    normalized[id] = list;
  }
  return { ok: true, intakes: normalized };
}
