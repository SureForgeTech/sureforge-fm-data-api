// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
export const protectiveHeaders: Readonly<Record<string, string>>;
export const MAX_EMBEDDING_BYTES: number;

export interface FrameAncestorOptions {
  allowLoopbackHttp?: boolean;
}

export type IntakeEmbeddingParse =
  | { ok: true; intakes: Record<string, string[]> }
  | { ok: false };

export function intakeEmbeddingsFile(
  environment?: Readonly<Record<string, string | undefined>>
): string;
export function normalizeFrameAncestor(value: unknown, options?: FrameAncestorOptions): string | undefined;
export function frameAncestorsCsp(origins: readonly string[]): string;
export function parseIntakeEmbeddingConfig(text: string, options?: FrameAncestorOptions): IntakeEmbeddingParse;
