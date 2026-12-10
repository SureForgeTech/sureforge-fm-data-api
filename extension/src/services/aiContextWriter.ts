import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'fs/promises';
import type MarkdownItParser from 'markdown-it';
import { dirname, join } from 'path';

import { AI_CONTEXT_END_MARKER, AI_CONTEXT_START_MARKER } from './aiContextRenderer';
import { resolveConfinedFile } from '../utils/pathConfinement';
import { renameReplacing } from '../utils/renameReplacing';

const MAX_EXISTING_FILE_BYTES = 5 * 1024 * 1024;

export type SectionWriteMode = 'created' | 'replaced' | 'appended';

interface SectionMarkers {
  start: string;
  end: string;
  name: string;
  preserveEndOfLine?: boolean;
  markdownMarkerName?: string;
}

const AI_CONTEXT_MARKERS: SectionMarkers = {
  start: AI_CONTEXT_START_MARKER,
  end: AI_CONTEXT_END_MARKER,
  name: 'filemaker-ai-context'
};

export class MarkersMissingError extends Error {
  public constructor(section = AI_CONTEXT_MARKERS.name) {
    super(`The file exists but has no ${section} section.`);
    this.name = 'MarkersMissingError';
  }
}

/**
 * Puts `wrapped` (content already between the start and end markers) into `existing`:
 *  - no file, or an empty file: the new text is the file;
 *  - one well-formed marker pair: only that section is replaced, the rest is kept byte for byte;
 *  - no markers: throws MarkersMissingError unless `allowAppend`, which adds the section at the end;
 *  - anything else (a lone marker, two sections, reversed markers): refused, nothing guessed.
 */
export function applyMarkerSection(
  existing: string | undefined,
  wrappedText: string,
  allowAppend: boolean,
  markers: SectionMarkers = AI_CONTEXT_MARKERS
): { text: string; mode: SectionWriteMode } {
  let wrapped = wrappedText;
  if (existing === undefined || existing.length === 0) {
    return { text: wrapped, mode: 'created' };
  }

  const markdown = markers.markdownMarkerName ? findMarkdownMarkers(existing, markers) : undefined;
  const { starts, ends } = markdown ?? {
    starts: findOccurrences(existing, markers.start),
    ends: findOccurrences(existing, markers.end)
  };
  const [startIndex] = starts;
  const [endIndex] = ends;
  if (startIndex === undefined && endIndex === undefined) {
    if (!allowAppend) {
      throw new MarkersMissingError(markers.name);
    }
    const eol = detectEol(existing);
    const separator = existing.endsWith('\n\n')
      ? ''
      : existing.endsWith('\n')
        ? eol
        : `${eol}${eol}`;
    const prefix = existing + separator;
    wrapped = toEol(wrapped, eol);
    const text = prefix + wrapped;
    if (markdown) verifyMarkdownUpdate(text, markers, prefix, wrapped, '', true);
    return { text, mode: 'appended' };
  }

  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    startIndex === undefined ||
    endIndex === undefined ||
    endIndex < startIndex
  ) {
    throw new Error(
      `The file has a malformed ${markers.name} section (a missing, repeated or reversed marker). Fix or remove the markers and run the command again.`
    );
  }
  const eol = detectEol(existing.slice(startIndex, endIndex));
  wrapped = toEol(wrapped, eol === '\n' ? detectEol(existing) : eol);

  let tailStart = endIndex + markers.end.length;
  if (markers.preserveEndOfLine) {
    wrapped = wrapped.replace(/\r?\n$/, '');
  } else if (existing[tailStart] === '\r' && existing[tailStart + 1] === '\n') {
    tailStart += 2;
  } else if (existing[tailStart] === '\n') {
    tailStart += 1;
  }

  if (markdown?.codeBlocks.some((block) => block.start < tailStart && block.end > startIndex)) {
    throw new Error(
      'The existing guidance section contains a code block. Move it outside the section and run the command again.'
    );
  }
  const prefix = existing.slice(0, startIndex);
  const suffix = existing.slice(tailStart);
  const text = prefix + wrapped + suffix;
  if (markdown) verifyMarkdownUpdate(text, markers, prefix, wrapped, suffix);
  return { text, mode: 'replaced' };
}

/** The line ending of the first line break in `text` (`\n` when there is none). */
function detectEol(text: string): '\n' | '\r\n' {
  const index = text.indexOf('\n');
  return index > 0 && text[index - 1] === '\r' ? '\r\n' : '\n';
}

function toEol(text: string, eol: '\n' | '\r\n'): string {
  return eol === '\n' ? text : text.replace(/\r?\n/g, '\r\n');
}

function findOccurrences(text: string, needle: string): number[] {
  const offsets: number[] = [];
  let index = text.indexOf(needle);
  while (index !== -1) {
    offsets.push(index);
    index = text.indexOf(needle, index + needle.length);
  }
  return offsets;
}

function findMarkdownMarkers(text: string, markers: SectionMarkers) {
  // Keep the parser out of extension activation. A literal require also lets esbuild bundle it.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const MarkdownIt = require('markdown-it') as typeof MarkdownItParser;
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  const parser = new MarkdownIt('commonmark');
  const maxNesting = parser.options.maxNesting ?? Infinity;
  const tokens = parser.parse(text.slice(bom).replace(/\r\n?/g, '\n'), {});

  // Map parser line numbers back to offsets in the original text, including its BOM and CRs.
  const lineOffsets = [bom];
  for (const match of text.matchAll(/\r\n?|\n/g)) {
    lineOffsets.push(match.index + match[0].length);
  }
  const protectedLines = new Uint8Array(lineOffsets.length);
  const codeBlocks: Array<{ start: number; end: number; type: 'fence' | 'code_block' }> = [];
  // Block tokens inside lists and quotes are part of the same flat token stream.
  for (const { type, map, level } of tokens) {
    // At this depth the parser can skip source lines without reporting their code blocks.
    if (level + 1 >= maxNesting && (type === 'list_item_open' || type === 'blockquote_open')) {
      throw new Error(
        'The Markdown file has too many nested lists or quotes to check safely. Reduce the nesting and run the command again.'
      );
    }
    if (!map) continue;
    const [start, end] = map;
    if (type === 'fence' || type === 'code_block') {
      protectedLines.fill(1, start, end);
      codeBlocks.push({ start: lineOffsets[start]!, end: lineOffsets[end] ?? text.length, type });
    } else if (type === 'html_block') {
      // The marker comment can start its own HTML block.
      protectedLines.fill(1, start + 1, end);
    }
  }

  const starts: number[] = [];
  const ends: number[] = [];
  for (const [index, offset] of lineOffsets.entries()) {
    if (protectedLines[index]) continue;
    const line = text.slice(offset, lineOffsets[index + 1]).replace(/\r\n?$|\n$/, '');
    if (line === markers.start) starts.push(offset);
    else if (line === markers.end) ends.push(offset);
    else if (markers.markdownMarkerName && line.includes(markers.markdownMarkerName)) {
      throw new Error(
        `The file has a damaged ${markers.name} marker. Fix or remove the markers and run the command again.`
      );
    }
  }
  return { starts, ends, codeBlocks };
}

function verifyMarkdownUpdate(
  text: string,
  markers: SectionMarkers,
  prefix: string,
  wrapped: string,
  suffix: string,
  appending = false
): void {
  const { starts, ends, codeBlocks } = findMarkdownMarkers(text, markers);
  const start = prefix.length;
  const end = start + wrapped.replace(/\r?\n$/, '').length - markers.end.length;
  if (
    starts.length === 1 &&
    starts[0] === start &&
    ends.length === 1 &&
    ends[0] === end &&
    text.slice(0, start) === prefix &&
    text.slice(start + wrapped.length) === suffix
  ) {
    return;
  }
  if (
    appending &&
    codeBlocks.some((block) => block.type === 'fence' && block.start <= start && block.end > start)
  ) {
    throw new Error(
      'The Markdown file has an unclosed code fence. Close the fence and run the command again.'
    );
  }
  throw new Error(
    'The Markdown section could not be updated safely. Check the section markers and surrounding Markdown, then run the command again.'
  );
}

/**
 * Writes `text` by creating a new file next to the target and renaming it over the target.
 * A rename replaces a link at the target instead of following it, so a link planted after the
 * path check cannot redirect the write. A swapped parent folder is not covered; that needs
 * write access to the workspace by another local process.
 */
export async function writeFileAtomic(targetPath: string, text: string): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  // path-join disposition: the target path comes from resolveConfinedFile, so this temporary file is written next to a confined target.
  const temporary = join(dirname(targetPath), `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temporary, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    try {
      const existing = await stat(targetPath);
      await chmod(temporary, existing.mode & 0o777);
    } catch {
      // New file: keep the default mode.
    }
    await renameReplacing(temporary, targetPath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export class UnsupportedEncodingError extends Error {
  public constructor() {
    super(
      'The target file is not valid UTF-8 text (for example Latin-1 or UTF-16). It was not changed. Convert it to UTF-8 or choose another file.'
    );
    this.name = 'UnsupportedEncodingError';
  }
}

/**
 * Reads an existing file as strict UTF-8 (a BOM is kept as part of the text). Anything else,
 * including UTF-16 and Latin-1 with accented letters, is refused: rewriting it as UTF-8 would
 * corrupt the user's file. Returns undefined when there is no file.
 */
export async function readExistingFile(targetPath: string): Promise<string | undefined> {
  let bytes: Buffer;
  try {
    const stats = await stat(targetPath);
    if (stats.size > MAX_EXISTING_FILE_BYTES) {
      throw new Error('The target file is too large to update (over 5 MB).');
    }
    bytes = await readFile(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }

  if (bytes.includes(0)) {
    throw new UnsupportedEncodingError();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new UnsupportedEncodingError();
  }
}

/**
 * Writes only if the file still holds what the caller last read (`expected`; undefined means
 * it did not exist), so a prompt in between cannot let this overwrite an edit made meanwhile.
 * A change between this check and the rename remains possible but is a very small window.
 */
export async function writeFileIfUnchanged(
  targetPath: string,
  text: string,
  expected: string | undefined
): Promise<void> {
  const current = await readExistingFile(targetPath);
  if (current !== expected) {
    throw new Error(
      'The target file changed while the command was running. Nothing was written; run the command again.'
    );
  }
  await writeFileAtomic(targetPath, text);
}

/** True when git already tracks `absolutePath` in the repository at `directory`. */
export function isTrackedByGit(directory: string, absolutePath: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      ['-C', directory, 'ls-files', '--error-unmatch', '--', absolutePath],
      { timeout: 5000, windowsHide: true },
      (error) => resolvePromise(!error)
    );
  });
}

/** One `.gitignore` line for a path inside the repository root: anchored, glob characters escaped. */
export function gitignoreLine(relativePath: string): string {
  if (relativePath.includes('\0') || relativePath.includes('\r') || relativePath.includes('\n')) {
    throw new Error('The path cannot be represented as a single .gitignore line.');
  }
  let suffixStart = relativePath.length;
  while (suffixStart > 0 && relativePath[suffixStart - 1] === ' ') {
    suffixStart--;
  }
  const escaped = relativePath
    .slice(0, suffixStart)
    .replace(/[\\*?[\]]/g, (character) => `\\${character}`)
    .replace(/^([#!])/, '\\$1');
  return `/${escaped}${'\\ '.repeat(relativePath.length - suffixStart)}`;
}

/**
 * Adds the file to the `.gitignore` at the root of the workspace folder (created if missing).
 * Returns false when the line is already there. The `.gitignore` path is confined like any
 * other: a link in its place is refused.
 */
export async function addToGitignore(
  workspaceRoot: string,
  relativePath: string
): Promise<boolean> {
  const target = await resolveConfinedFile('.gitignore', workspaceRoot, [workspaceRoot]);
  const line = gitignoreLine(relativePath);
  const existing = (await readExistingFile(target.path)) ?? '';
  if (existing.split(/\r?\n/).some((candidate) => candidate === line)) {
    return false;
  }

  const prefix = existing.length === 0 || existing.endsWith('\n') ? existing : `${existing}\n`;
  await writeFileAtomic(
    target.path,
    `${prefix}${prefix.length > 0 ? '\n' : ''}# FileMaker AI context (generated; contains database structure)\n${line}\n`
  );
  return true;
}
