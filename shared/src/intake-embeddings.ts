import { z } from 'zod';

/**
 * Publisher-owned public intake embedding manifest (`intake-embeddings.json` beside
 * `portal.meta.json`, authored at `.fmweb/intake-embeddings.json`). Only a published public
 * `/intake/<id>` document named here may be framed by the exact HTTPS parent origins listed;
 * every other route keeps `X-Frame-Options: DENY` and `frame-ancestors 'none'`.
 * Mirrors `runtime-next/lib/protective-headers.mjs`, which Next loads without transpiling shared.
 */
const MAX_EMBEDDING_BYTES = 65536;
const MAX_ORIGIN_LENGTH = 256;
const MAX_EMBEDDED_INTAKES = 50;
const intakeId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);

export function normalizeFrameAncestor(value: string): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ORIGIN_LENGTH) return undefined;
  if (value.trim() !== value || value.includes('*')) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return undefined;
  return url.protocol === 'https:' ? url.origin : undefined;
}

const frameAncestors = z.array(z.string().min(1).max(MAX_ORIGIN_LENGTH)).min(1).max(20)
  .superRefine((origins, context) => {
    const seen = new Set<string>();
    origins.forEach((origin, index) => {
      const canonical = normalizeFrameAncestor(origin);
      if (!canonical) {
        context.addIssue({ code: 'custom', path: [index], message: 'Use an exact HTTPS origin without wildcards, credentials, path, query or fragment.' });
      } else if (seen.has(canonical)) {
        context.addIssue({ code: 'custom', path: [index], message: 'Each parent origin may be listed once.' });
      } else {
        seen.add(canonical);
      }
    });
  })
  .transform((origins) => origins.map((origin) => normalizeFrameAncestor(origin)!));

export const intakeEmbeddingManifestSchema = z.strictObject({
  version: z.literal(1),
  intakes: z.record(intakeId, z.strictObject({ frameAncestors }))
    .refine((intakes) => Object.keys(intakes).length <= MAX_EMBEDDED_INTAKES, {
      message: `At most ${MAX_EMBEDDED_INTAKES} intakes may be embedded.`
    })
});

export type IntakeEmbeddingManifest = z.infer<typeof intakeEmbeddingManifestSchema>;

export const EMPTY_INTAKE_EMBEDDINGS: IntakeEmbeddingManifest = { version: 1, intakes: {} };

/** Parse and validate manifest JSON text with a byte bound before parsing. */
export function parseIntakeEmbeddingManifest(
  text: string,
  maxBytes = MAX_EMBEDDING_BYTES
): { ok: true; manifest: IntakeEmbeddingManifest } | { ok: false } {
  if (new TextEncoder().encode(text).byteLength > maxBytes) return { ok: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  // Zod's z.record strips an own "__proto__" key; refuse it explicitly so publisher and runtime agree.
  const intakes =
    raw && typeof raw === 'object' ? (raw as { intakes?: unknown }).intakes : undefined;
  if (intakes && typeof intakes === 'object' && Object.hasOwn(intakes, '__proto__')) {
    return { ok: false };
  }
  const parsed = intakeEmbeddingManifestSchema.safeParse(raw);
  return parsed.success ? { ok: true, manifest: parsed.data } : { ok: false };
}
