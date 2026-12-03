// A visitor's file: accepted here or refused here, on the server, by the bounds the developer
// set. Nothing staged is ever served to the public - the file reaches FileMaker's container
// through the deployment's own account, and staff read it through the staff area alone.
import { randomBytes } from 'node:crypto';
import { intakeDefinitionSchema, type IntakeDefinition } from '@fmweb/shared';

export interface StagedFile {
  name: string;
  type: string;
  bytes: Buffer;
}

/** The staging area of this host process: bounded like every other store here. */
const staged = new Map<string, { fieldId: string; file: StagedFile; expiresAt: number }>();
const STAGED_FILES = 50;
const STAGED_SECONDS = 3600;

export type UploadOutcome =
  | { status: 'ok'; token: string }
  | { status: 'refused'; reason: 'no-field' | 'too-large' | 'wrong-type' | 'empty' | 'shaped' };

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
};

/**
 * Stage one file for one field of one form. The field's own bounds decide: a size the developer
 * set and a type list the developer set - a request cannot name a bigger size or a wider type.
 */
export function stageUpload(definition: IntakeDefinition, fieldId: unknown, file: {
  name?: unknown; type?: unknown; size?: unknown; bytes?: unknown
}, now = Date.now()): UploadOutcome {
  const form = intakeDefinitionSchema.parse(definition);
  const field = form.fields.find((candidate) => candidate.id === fieldId && candidate.kind === 'file');
  if (!field) return { status: 'refused', reason: 'no-field' };
  if (typeof file.name !== 'string' || file.name.length > 200 || /[/\\\r\n\0]/.test(file.name)) {
    return { status: 'refused', reason: 'shaped' };
  }
  if (!(file.bytes instanceof Uint8Array) || file.bytes.length === 0) return { status: 'refused', reason: 'empty' };
  const bytes = Buffer.from(file.bytes);
  if (bytes.length > (field.maxBytes ?? 2 * 1024 * 1024)) return { status: 'refused', reason: 'too-large' };
  // The type list is the developer's: a name's extension and a declared type must both fit
  // whatever the form allows, and a request cannot widen it.
  const allowed = field.accept ?? [];
  if (allowed.length) {
    const extension = extensionOf(file.name);
    const declared = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    const fits = allowed.some((token) => {
      const wanted = token.toLowerCase();
      return wanted === extension || wanted === declared
        || (wanted.endsWith('/*') && declared.startsWith(wanted.slice(0, -1)));
    });
    if (!fits) return { status: 'refused', reason: 'wrong-type' };
  }
  for (const [key, entry] of staged) {
    if (entry.expiresAt <= now) staged.delete(key);
  }
  if (staged.size >= STAGED_FILES) return { status: 'refused', reason: 'shaped' };
  const token = cryptoToken();
  staged.set(token, { fieldId: field.id, file: { name: file.name, type: typeof file.type === 'string' ? file.type : '', bytes }, expiresAt: now + STAGED_SECONDS * 1000 });
  return { status: 'ok', token };
}

/** Random, unguessable, and nothing a request could predict. */
function cryptoToken(): string {
  return randomBytes(24).toString('hex');
}

/** The staged file a token names, or nothing: a token is consumed by the write, once. */
export function takeStaged(token: unknown, fieldId: string, now = Date.now()): StagedFile | undefined {
  if (typeof token !== 'string') return undefined;
  const entry = staged.get(token);
  if (!entry || entry.expiresAt <= now || entry.fieldId !== fieldId) return undefined;
  staged.delete(token);
  return entry.file;
}
