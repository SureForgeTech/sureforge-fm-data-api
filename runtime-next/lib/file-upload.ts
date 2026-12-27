// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// A visitor's file: accepted here or refused here, on the server, by the bounds the developer
// set. Nothing staged is ever served to the public - the file reaches FileMaker's container
// through the deployment's own account, and staff read it through the staff area alone.
import { randomBytes } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { intakeDefinitionSchema, type IntakeDefinition } from '@fmweb/shared';

export interface StagedFile {
  name: string;
  type: string;
  bytes: Buffer;
}

interface StagedEntry {
  formId: string;
  fieldId: string;
  file: StagedFile;
  expiresAt: number;
  reserved?: boolean;
}

/** The staging area of this host process: bounded like every other store here. */
const staged = new Map<string, StagedEntry>();
const STAGED_FILES = 50;
const STAGED_SECONDS = 600;
/** The largest body this surface will read at all, whatever the form allows. */
export const UPLOAD_BODY_CAP = 10 * 1024 * 1024;
/** The existing executable block applies even to explicitly listed types. */
const EXECUTABLE = ['.php', '.phtml', '.exe', '.dll', '.sh', '.bash', '.js', '.mjs', '.bat', '.cmd', '.com', '.scr', '.jar', '.msi', '.ps1', '.hta', '.vbs'];
const EXPLICIT_ONLY = [
  '.docm', '.xlsm', '.pptm', '.dotm', '.xltm', '.potm', '.ppsm', '.xlam', '.sldm',
  '.wsf', '.wsh', '.vbe', '.jse', '.psm1', '.pif', '.reg', '.lnk', '.url', '.inf', '.cpl', '.msc',
  '.gadget', '.py', '.pl', '.rb', '.command', '.applescript', '.scpt',
  '.iso', '.img', '.dmg', '.pkg', '.mpkg', '.msp', '.app', '.apk', '.appx', '.msix', '.deb', '.rpm',
  '.html', '.htm', '.svg', '.xhtml', '.xht', '.svgz', '.mht', '.mhtml', '.shtml', '.xml', '.xsl'
];

/** A signature is a small line drawing: far below this, whatever the form allows elsewhere. */
export const SIGNATURE_BYTES = 512 * 1024;

/**
 * Whether these bytes are one whole PNG picture of a sensible size, and nothing after it. The
 * browser's word for a file is not enough: staff are shown this picture.
 */
export function signaturePicture(bytes: Uint8Array): boolean {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length > SIGNATURE_BYTES || data.length < 45 || data.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') return false;
  const rows: Buffer[] = [];
  let rowBytes = 0;
  let height = 0;
  for (let at = 8, first = true; at + 12 <= data.length; first = false) {
    const length = data.readUInt32BE(at);
    const kind = data.toString('latin1', at + 4, at + 8);
    const next = at + 12 + length;
    if (next > data.length || first !== (kind === 'IHDR')) return false;
    if (first && (length !== 13 || [at + 8, at + 12].some((side) => data.readUInt32BE(side) < 1 || data.readUInt32BE(side) > 2000))) return false;
    if (crc32(data.subarray(at + 4, next - 4)) !== data.readUInt32BE(next - 4)) return false;
    if (first) {
      // Eight-bit gray, colour, or colour with transparency, top to bottom: what browsers draw.
      const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[data[at + 17]!];
      if (!channels || data[at + 16] !== 8 || data[at + 18] || data[at + 19] || data[at + 20]) return false;
      rowBytes = data.readUInt32BE(at + 8) * channels + 1;
      height = data.readUInt32BE(at + 12);
    } else if (kind === 'IDAT') rows.push(data.subarray(at + 8, next - 4));
    else if (kind === 'IEND') return length === 0 && next === data.length && wholePixels(rows, rowBytes, height);
    // A capital first letter marks a part a viewer must understand; there are no others here.
    else if (!/^[a-z]/.test(kind)) return false;
    at = next;
  }
  return false;
}

/** PNG's checksum. Node has one of its own only in versions newer than the oldest we support. */
const CRC = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});
function crc32(data: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of data) value = CRC[(value ^ byte) & 255]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

/** Whether the compressed part unpacks to exactly the rows the picture claims, and no more. */
function wholePixels(parts: Buffer[], rowBytes: number, height: number): boolean {
  try {
    const pixels = inflateSync(Buffer.concat(parts), { maxOutputLength: rowBytes * height });
    if (pixels.length !== rowBytes * height) return false;
    for (let row = 0; row < pixels.length; row += rowBytes) if (pixels[row]! > 4) return false;
    return true;
  } catch { return false; }
}

export function fileSizeLimit(field: { maxBytes?: number; signature?: true }): number {
  if (field.signature) return SIGNATURE_BYTES;
  return field.maxBytes ?? 2 * 1024 * 1024;
}

export function stagingFull(now = Date.now()): boolean {
  for (const [key, entry] of staged) {
    if (entry.expiresAt <= now && !entry.reserved) staged.delete(key);
  }
  return staged.size >= STAGED_FILES;
}

/** The names a type family carries: a file admitted by type alone must look the part. */
function familyOf(declared: string): string[] | undefined {
  if (declared.startsWith('image/')) return ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic'];
  if (declared.startsWith('text/')) return ['.txt', '.csv', '.md', '.log', '.json', '.xml', '.yaml', '.yml'];
  if (declared.startsWith('video/')) return ['.mp4', '.mov', '.webm', '.m4v'];
  if (declared.startsWith('audio/')) return ['.mp3', '.wav', '.m4a', '.ogg'];
  return { 'application/pdf': ['.pdf'], 'application/zip': ['.zip'], 'application/json': ['.json'] }[declared];
}

export type UploadOutcome =
  | { status: 'ok'; token: string }
  | { status: 'refused'; reason: 'no-field' | 'too-large' | 'wrong-type' | 'empty' | 'shaped' | 'full' };

const extensionOf = (name: string): string => {
  name = name.replace(/[. ]+$/, '');
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
};

/**
 * Stage one file for one field of one form. The field's own bounds decide: a size the developer
 * set and a type list the developer set - a request cannot name a bigger size or a wider type.
 */
export function stageUpload(definition: IntakeDefinition, fieldId: unknown, file: {
  name?: unknown; type?: unknown; bytes?: unknown
}, now = Date.now()): UploadOutcome {
  const form = intakeDefinitionSchema.parse(definition);
  const field = form.fields.find((candidate) => candidate.id === fieldId && candidate.kind === 'file');
  if (!field) return { status: 'refused', reason: 'no-field' };
  if (typeof file.name !== 'string' || file.name.length > 200 || /[/\\\r\n\0]/.test(file.name)) {
    return { status: 'refused', reason: 'shaped' };
  }
  const data = file.bytes;
  if (!(data instanceof Uint8Array || data instanceof ArrayBuffer) || data.byteLength === 0) return { status: 'refused', reason: 'empty' };
  if (data.byteLength > fileSizeLimit(field)) return { status: 'refused', reason: 'too-large' };
  if (field.signature && !signaturePicture(new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer,
    data instanceof ArrayBuffer ? 0 : data.byteOffset, data.byteLength))) return { status: 'refused', reason: 'wrong-type' };
  // The type list is the developer's and every signal must fit it: the name's extension AND the
  // declared type, never either one alone - a name claiming one thing cannot ride a type
  // claiming another. An executable extension is never a document, whatever anything claims.
  const extension = extensionOf(file.name);
  const declared = typeof file.type === 'string' ? file.type.toLowerCase() : '';
  if (EXECUTABLE.includes(extension)) return { status: 'refused', reason: 'wrong-type' };
  const allowed = (field.accept ?? []).map((token) => token.toLowerCase());
  const extensionFits = allowed.includes(extension);
  if (EXPLICIT_ONLY.includes(extension) && !extensionFits) return { status: 'refused', reason: 'wrong-type' };
  if (allowed.length) {
    const typeTokens = allowed.filter((token) => !token.startsWith('.'));
    const typeFits = typeTokens.some((token) => declared === token
      || (token.endsWith('/*') && declared.startsWith(token.slice(0, -1))));
    if (!extensionFits && !typeFits) return { status: 'refused', reason: 'wrong-type' };
    // A file admitted by its declared type alone must look like that type: the name cannot
    // claim one thing while the type claims another.
    if (!extensionFits && !familyOf(declared)?.includes(extension)) return { status: 'refused', reason: 'wrong-type' };
  }
  if (stagingFull(now)) return { status: 'refused', reason: 'full' };
  // File.arrayBuffer() supplies a fresh buffer the staging store can take ownership of.
  const bytes = data instanceof ArrayBuffer ? Buffer.from(data, 0, data.byteLength) : Buffer.from(data);
  const token = cryptoToken();
  staged.set(token, { formId: form.id, fieldId: field.id, file: field.signature ? { name: 'signature.png', type: 'image/png', bytes }
    : { name: file.name, type: typeof file.type === 'string' ? file.type : '', bytes }, expiresAt: now + STAGED_SECONDS * 1000 });
  return { status: 'ok', token };
}

/** Random, unguessable, and nothing a request could predict. */
function cryptoToken(): string {
  return randomBytes(24).toString('hex');
}

function availableEntry(token: string, fieldId: string, formId: string, now: number): StagedEntry | undefined {
  const entry = staged.get(token);
  // The token belongs to one field of one form: it never opens another's file.
  if (!entry || entry.reserved || entry.expiresAt <= now || entry.fieldId !== fieldId || entry.formId !== formId) return undefined;
  return entry;
}

export function stagedFile(token: string, fieldId: string, formId: string, now: number): StagedFile | undefined {
  return availableEntry(token, fieldId, formId, now)?.file;
}

/** Hold a required file through the write, even if its staging slot expires. */
export function reserveStaged(token: string, fieldId: string, formId: string, now: number): {
  file: StagedFile; finish(consumed: boolean): void;
} | undefined {
  const entry = availableEntry(token, fieldId, formId, now);
  if (!entry) return undefined;
  entry.reserved = true;
  return {
    file: entry.file,
    finish(consumed) {
      if (consumed) staged.delete(token);
      else entry.reserved = false;
    }
  };
}

/** The staged file a token names, or nothing: a token is consumed by the write, once. */
export function takeStaged(token: unknown, fieldId: string, formId: string, now = Date.now()): StagedFile | undefined {
  if (typeof token !== 'string') return undefined;
  const file = stagedFile(token, fieldId, formId, now);
  if (file) staged.delete(token);
  return file;
}

// An upload's whole body must arrive within 30 seconds plus one second per 128 KiB it may hold
// (about 1 Mbit/s): 46 seconds for the 2 MB default, about 110 seconds at the 10 MB maximum.
const UPLOAD_READ_BASE_MS = 30_000;
const UPLOAD_READ_BYTES_PER_SECOND = 128 * 1024;
export function uploadReadTimeoutMs(cap: number): number {
  return UPLOAD_READ_BASE_MS + Math.ceil(cap / UPLOAD_READ_BYTES_PER_SECOND) * 1000;
}
